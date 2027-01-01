import { NextRequest } from "next/server";

import type { Biomarker, Prisma } from "@/generated/prisma/client";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import {
  apiError,
  apiSuccess,
  getClientIp,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import {
  destroyedDetails,
  overwriteDetails,
} from "@/lib/sharing/audit-details";
import { prisma } from "@/lib/db";
import { invalidateUserHealthScore } from "@/lib/cache/invalidate";
import {
  aliasNamesByMarker,
  findAliasConflict,
  replaceAliases,
} from "@/lib/labs/biomarker-aliases";
import { serialiseBiomarker } from "@/lib/labs/biomarker-dto";
import { labValueOnMarkerScale } from "@/lib/labs/serialise";
import {
  checkMarkerUnits,
  lockMarker,
  replaceMarkerUnits,
  unitsByMarker,
  unitsOf,
} from "@/lib/labs/biomarker-units";
import {
  MarkerMovedError,
  convertMarkerReadings,
  planMarkerUnitChange,
  type MarkerUnitChange,
} from "@/lib/labs/marker-unit-change";
import { boundsInMarkerUnit } from "@/lib/labs/marker-edit-numbers";
import { reconvertMarkerReadings } from "@/lib/labs/marker-unit-reconvert";
import { UNIT_MOVED_MESSAGE, nameFormerTextUnit } from "@/lib/labs/unit-moved";
import { biomarkerStatusScope } from "@/lib/insights/biomarker-status";
import { mergedInto } from "@/lib/labs/biomarker-merge";
import { encryptContextToBytes } from "@/lib/labs/biomarker-store";
import { matchAnalyteKey } from "@/lib/labs/analyte-match";
import { DIMENSIONLESS_UNIT, markerHasNoUnit } from "@/lib/labs/dimensionless";
import type { MarkerUnitFactor } from "@/lib/labs/unit-conversion/convert";
import { sameLabUnit } from "@/lib/labs/unit-normalise";
import { annotate } from "@/lib/logging/context";
import { computeLabTrend } from "@/lib/labs/lab-trend";
import { retireLabImportKeys } from "@/lib/labs/fhir-import/import-keys";

/** Upper bound on readings the trend line reads. */
const LAB_TREND_READ_CAP = 2000;
import { updateBiomarkerSchema } from "@/lib/validations/biomarkers";
import { effectiveBound, isInvertedRange } from "@/lib/validations/labs";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

/**
 * v1.18.1 — single Biomarker resource (`/api/biomarkers/{id}`).
 *
 * PUT applies a partial edit (`data` built field-by-field; an explicit `null`
 * clears `context` / `panel` / a bound, an omitted key leaves it untouched).
 * `aliases` and `units` each replace their whole set when sent.
 * DELETE hard-deletes the catalog definition together with every reading it
 * owns, in one userId-narrowed transaction — removing a biomarker is a
 * deliberate "drop this and its values" action. Cross-user rows surface as
 * 404 (existence sealed).
 */

type RouteParams = { params: Promise<{ id: string }> };

export const GET = apiHandler(
  async (_request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireRecordAuth("read", "labs");
    const { id } = await params;

    const row = await prisma.biomarker.findFirst({ where: { id } });
    if (!row || row.userId !== user.id) {
      // v1.43 — a marker merged into another names where it went, so a
      // client holding the old id (a cached screen, a bookmark) can follow.
      const into = await mergedInto(user.id, id);
      return apiError("Biomarker not found", 404, {
        errorCode: "labs.biomarker.notFound",
        ...(into ? { mergedInto: into } : {}),
      });
    }

    const [aliases, units, readings] = await Promise.all([
      aliasNamesByMarker(prisma, user.id, [row]),
      unitsByMarker(prisma, user.id, [row.id]),
      // v1.44 — the marker's numeric readings for the trend line. The cap is
      // far above any real panel history.
      prisma.labResult.findMany({
        where: {
          userId: user.id,
          biomarkerId: id,
          deletedAt: null,
          value: { not: null },
        },
        // Newest first, so a capped read keeps the recent end of the series
        // (the staleness check reads the newest reading); the fit sorts.
        orderBy: { takenAt: "desc" },
        take: LAB_TREND_READ_CAP,
        select: { takenAt: true, value: true, unit: true },
      }),
    ]);
    const trend = computeLabTrend(
      trendPoints(row, units.get(row.id) ?? [], readings),
      { low: row.lowerBound, high: row.upperBound },
      new Date(),
    );

    annotate({
      action: { name: "labs.biomarker.get" },
      meta: {
        biomarkerId: id,
        trend: trend.status,
      },
    });

    return apiSuccess({
      ...serialiseBiomarker(
        row,
        aliases.get(row.id) ?? [],
        units.get(row.id) ?? [],
      ),
      trend,
    });
  },
);

/**
 * The trend's points in the marker's unit. A reading stored as printed under
 * another unit (from before every reading was converted on write) is read the
 * way the chart reads it, and left out when it does not convert, so the trend
 * and the line it describes are one series.
 */
function trendPoints(
  marker: { unit: string; analyteKey: string | null },
  units: readonly MarkerUnitFactor[],
  readings: readonly { takenAt: Date; value: number | null; unit: string }[],
): { takenAt: Date; value: number }[] {
  return readings.flatMap((r) => {
    const value =
      r.value === null
        ? null
        : labValueOnMarkerScale(r.value, r.unit, { ...marker, units });
    return value === null ? [] : [{ takenAt: r.takenAt, value }];
  });
}

/**
 * A marker without a unit (minted from a text result, or the unity) holds a
 * range that came with no unit. Given a real unit, those numbers are not a
 * window in it, so they give way to the bounds the edit sends, or to none:
 * the rule the first numeric import reading follows (`adoptFirstNumericUnit`).
 * Moving to the unity keeps them. The same holds for a marker without live
 * numbers whose new unit nothing converts into (`unconvertible`). Sets the
 * cleared bounds on `data` and says whether the stored ones are gone.
 */
function dropUnitlessBounds(
  storedUnit: string,
  unconvertible: boolean,
  edit: {
    unit?: string;
    lowerBound?: number | null;
    upperBound?: number | null;
  },
  data: Prisma.BiomarkerUncheckedUpdateInput,
): boolean {
  if (edit.unit === undefined) return false;
  if (!markerHasNoUnit(storedUnit) && !unconvertible) return false;
  if (markerHasNoUnit(edit.unit)) return false;
  if (edit.lowerBound === undefined) data.lowerBound = null;
  if (edit.upperBound === undefined) data.upperBound = null;
  return true;
}

/**
 * The readings a unit change would relabel: live numbers only. A marker whose
 * readings were all deleted holds nothing the new unit could misstate, and
 * the undo of such a delete refuses to bring a number back under a unit it
 * was not written in (`labs/restore`, #1116).
 */
function liveNumericReadings(userId: string, biomarkerId: string) {
  return {
    userId,
    biomarkerId,
    value: { not: null },
    deletedAt: null,
  } satisfies Prisma.LabResultWhereInput;
}

/**
 * A marker's unit labels every number linked to it: readers resolve the unit
 * from the marker, and the stored numbers are in the old unit. So a unit
 * changes only together with the numbers (`marker-unit-change.ts`), and only
 * once the person has seen what that does and said so (`unitConversion`).
 * Without it, or when it was given for another unit than the marker now has,
 * the edit is refused with what the question needs: how many live numbers
 * change, and the newest one before and after. `converted` is null when
 * nothing knows the pair; the person then sends the factor.
 *
 * Only live readings ask (`liveNumericReadings`). Without any, a pair that is
 * known converts at once what else the marker holds (its range, its further
 * units, deleted numbers an undo may bring back); for an unknown one there is
 * no change to plan and the range gives way (`dropUnitlessBounds`).
 * Only a real change gets here:
 * another spelling of the same unit relabels nothing. A marker cannot go back
 * to having no unit while it holds numbers; there is nothing to convert into.
 *
 * A marker without a unit (empty, or the unity) never gets here. Its numbers
 * state no unit, so there is none to convert from: naming one is the person's
 * statement about every number the marker holds, and those readings take it
 * with the marker (`stampFirstUnit`).
 */
async function planUnitChange(
  userId: string,
  marker: { id: string; name: string } & Parameters<
    typeof planMarkerUnitChange
  >[0]["marker"],
  units: readonly MarkerUnitFactor[],
  edit: {
    name?: string;
    unit: string;
    unitConversion?: { from: string; factor?: number };
  },
): Promise<{ change: MarkerUnitChange | null } | { error: Response }> {
  const toNoUnit = markerHasNoUnit(edit.unit);
  // A number that names no unit has nothing to convert and stays as it is, so
  // it is not counted among those that change.
  const where = {
    ...liveNumericReadings(userId, marker.id),
    ...(toNoUnit ? {} : { unit: { not: "" } }),
  };
  const readingCount = await prisma.labResult.count({ where });
  const agreed =
    edit.unitConversion !== undefined &&
    sameLabUnit(edit.unitConversion.from, marker.unit);
  const logRefusal = (reason: string) =>
    annotate({
      action: { name: "labs.biomarker.update.unit-locked" },
      meta: { biomarkerId: marker.id, readingCount, reason },
    });
  const locked = (conversion?: Record<string, unknown>) => {
    logRefusal(conversion ? "unconfirmed" : "no_unit");
    return {
      error: apiError(
        "The unit of a biomarker with readings changes only with its values",
        422,
        {
          errorCode: "biomarkers.unit.locked",
          readingCount,
          ...(conversion ? { conversion } : {}),
        },
      ),
    };
  };
  const nothingLive = readingCount === 0 && !agreed;
  if (toNoUnit) {
    return nothingLive ? { change: null } : locked();
  }

  const plan = planMarkerUnitChange({
    marker,
    units,
    to: edit.unit,
    analyteKey: matchAnalyteKey({
      name: edit.name ?? marker.name,
      unit: edit.unit,
    }),
    factor: agreed ? edit.unitConversion?.factor : undefined,
  });
  if (nothingLive) return { change: plan.kind === "ok" ? plan.change : null };
  if (plan.kind === "refused") {
    logRefusal("not_convertible");
    return {
      error: apiError("The readings cannot be converted to this unit", 422, {
        errorCode: "biomarkers.unit.notConvertible",
        readingCount,
      }),
    };
  }
  if (agreed && plan.kind === "ok") return { change: plan.change };

  const newest = await prisma.labResult.findMany({
    where,
    orderBy: [{ takenAt: "desc" }, { id: "desc" }],
    take: 50,
    select: { value: true, unit: true },
  });
  const value =
    newest.find((r) => sameLabUnit(r.unit, marker.unit))?.value ?? null;
  return locked({
    from: marker.unit,
    factorNeeded: plan.kind === "factorNeeded",
    value,
    converted:
      plan.kind === "ok" && value !== null ? plan.change.convert(value) : null,
  });
}

/**
 * The numbers of a marker that had no unit, written under the unit it was
 * just given. Values are untouched: they never stated a unit, so there is
 * nothing to convert. Deleted readings are included, so an undo brings them
 * back under the unit the marker now has (`labs/restore` compares the two).
 * A reading that states a real unit is never matched.
 */
/**
 * Asks before a first unit is stamped onto numbers. The stamp cannot be taken
 * back: afterwards the readings carry the unit like any reading entered under
 * it, nothing on the row tells the two apart, and the ordinary lock holds. A
 * wrong unit (mg/dL for mmol/L, or a ratio such as the INR kept in `"1"` on
 * purpose) would label the whole history. So the change waits for
 * `confirmUnitStamp: true`, and the refusal carries how many live numbers
 * would take the unit, for the question the editor asks. Nothing to stamp,
 * nothing to ask.
 */
async function askBeforeStamp(userId: string, biomarkerId: string) {
  const readingCount = await prisma.labResult.count({
    where: {
      ...liveNumericReadings(userId, biomarkerId),
      unit: { in: ["", DIMENSIONLESS_UNIT] },
    },
  });
  if (readingCount === 0) return null;
  annotate({
    action: { name: "labs.biomarker.update.unit-stamp-unconfirmed" },
    meta: { biomarkerId, readingCount },
  });
  return apiError(
    "Giving this biomarker a unit relabels its readings; confirm first",
    409,
    { errorCode: "biomarkers.unit.confirmStamp", readingCount },
  );
}

async function stampFirstUnit(
  tx: Prisma.TransactionClient,
  userId: string,
  biomarkerId: string,
  unit: string,
): Promise<number> {
  const { count } = await tx.labResult.updateMany({
    where: {
      userId,
      biomarkerId,
      value: { not: null },
      unit: { in: ["", DIMENSIONLESS_UNIT] },
    },
    data: { unit },
  });
  return count;
}

/** The marker has another unit than the edit was made against. */
function markerMoved() {
  return apiError(UNIT_MOVED_MESSAGE, 409, {
    errorCode: "biomarkers.unit.moved",
  });
}

/**
 * The further units an edit stores: the set it sends, checked against the unit
 * the marker has after the edit, or none when the unit changes without them
 * (every factor pointed into the old unit). A change that converts the
 * readings moves the factors with them. Null leaves the stored set alone.
 */
function unitsForEdit(
  id: string,
  edit: { unit?: string; units?: { unit: string; factor: number }[] },
  storedUnit: string,
  unitChanges: boolean,
  change: MarkerUnitChange | null,
):
  | { ok: true; units: { unit: string; factor: number }[] | null }
  | { ok: false; error: Response } {
  if (change && edit.units === undefined) {
    return { ok: true, units: change.units };
  }
  if (edit.units === undefined) {
    return { ok: true, units: unitChanges ? [] : null };
  }
  const checked = checkMarkerUnits(edit.unit ?? storedUnit, edit.units);
  if (checked.ok) return { ok: true, units: checked.units };
  annotate({
    action: { name: "labs.biomarker.update.units-refused" },
    meta: { biomarkerId: id, reason: checked.reason },
  });
  return {
    ok: false,
    error: apiError("These units cannot be added to the biomarker", 422, {
      errorCode: `biomarkers.units.${checked.reason}`,
      ...(checked.unit ? { unit: checked.unit } : {}),
    }),
  };
}

/**
 * The fields of a marker the edit's audit row shows before and after. A
 * factor changes what every reading in that unit stores, so the feed shows
 * the set too.
 */
function auditedMarker(
  marker: {
    name: string;
    unit: string;
    lowerBound: number | null;
    upperBound: number | null;
    panel: string | null;
    hidden: boolean;
  },
  units: readonly { unit: string; factor: number }[],
) {
  return {
    name: marker.name,
    unit: marker.unit,
    lowerBound: marker.lowerBound,
    upperBound: marker.upperBound,
    panel: marker.panel,
    hidden: marker.hidden,
    units: unitsAudit(units),
  };
}

/** A marker's units as one audit value: "mil/mm3 = 1, /nL = 1000". */
function unitsAudit(units: readonly { unit: string; factor: number }[]) {
  return units.length > 0
    ? units.map((u) => `${u.unit} = ${u.factor}`).join(", ")
    : null;
}

/**
 * Write the edit in one transaction: the marker, its aliases and units, and
 * the stored readings a unit or a factor change moves. Null when the marker
 * was given another unit since `existing` was read; nothing is written then.
 */
async function writeEdit(
  userId: string,
  existing: Biomarker,
  edit: {
    data: Prisma.BiomarkerUncheckedUpdateInput;
    namesFirstUnit: boolean;
    aliases: string[] | undefined;
    units: MarkerUnitFactor[] | null;
    unitsBefore: MarkerUnitFactor[];
    change: MarkerUnitChange | null;
  },
) {
  const { id } = existing;
  const { change, units } = edit;
  const write = async (tx: Prisma.TransactionClient) => {
    // An edit that sends no column of the marker itself (units only) writes
    // no row of it, so nothing would hold two such edits apart.
    if ((await lockMarker(tx, userId, id)) !== existing.unit) {
      throw new MarkerMovedError();
    }
    let restamped = 0;
    let reconverted = 0;
    if (change) {
      reconverted = await convertMarkerReadings(
        tx,
        userId,
        { marker: existing, units: edit.unitsBefore },
        change,
      );
      // What a model wrote about the marker names the old numbers.
      await tx.insightStatusCache.deleteMany({
        where: { userId, metric: biomarkerStatusScope(id) },
      });
    }
    if (edit.data.unitChangedAt) {
      await nameFormerTextUnit(tx, userId, existing);
    }
    const updated = await tx.biomarker.update({
      where: { id },
      data: edit.data,
    });
    if (edit.namesFirstUnit) {
      restamped = await stampFirstUnit(tx, userId, id, updated.unit);
    }
    if (edit.aliases !== undefined) {
      await replaceAliases(tx, userId, updated, edit.aliases);
    }
    if (units) {
      await replaceMarkerUnits(tx, userId, id, units);
      reconverted += await reconvertMarkerReadings(tx, userId, updated, units);
    }
    return { updated, restamped, reconverted };
  };
  try {
    // A long history is written row by row.
    return await prisma.$transaction(write, {
      timeout: 60_000,
      maxWait: 10_000,
    });
  } catch (err) {
    if (err instanceof MarkerMovedError) return null;
    throw err;
  }
}

/**
 * The audit breadcrumb of a malformed edit. Through `auditLog()`, the only
 * writer that stamps `actorUserId`: without it a manager's malformed payload
 * reads as the owner's own.
 */
function auditInvalidUpdate(
  userId: string,
  biomarkerId: string,
  issues: Parameters<typeof sanitiseZodIssues>[0],
): void {
  const auditIssues = sanitiseZodIssues(issues, {
    stripValuesFromMessage: true,
  });
  fireAndForget(
    () =>
      auditLog("labs.biomarker.update.validation-failed", {
        userId,
        details: { issues: auditIssues, biomarkerId },
      }),
    { action: "audit.log.write" },
  );
}

export const PUT = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    // v1.37.0 — MANAGE, and the closest call in this domain: a reference range
    // recolours every reading under it, so this is the one admitted edit whose
    // error is silent rather than visible. C4 on the audit row is what puts it
    // in the owner's feed. The DELETE below resolves through the same labs
    // authority; it takes the readings with it and files the id.
    const { user } = await requireRecordAuth("manage", "labs");
    const { id } = await params;

    const existing = await prisma.biomarker.findFirst({ where: { id } });
    if (!existing || existing.userId !== user.id) {
      return apiError("Biomarker not found", 404, {
        errorCode: "labs.biomarker.notFound",
      });
    }

    const parsed = await parseJsonBody(request, updateBiomarkerSchema, {
      maxBytes: 16 * 1024,
      action: "labs.biomarker.update.validation-failed",
      countIssues: true,
      meta: { biomarkerId: id },
      errorCode: "labs.biomarker.update.invalid",
      onInvalid: (error) => auditInvalidUpdate(user.id, id, error.issues),
    });
    if (!parsed.ok) return parsed.error;

    const d = parsed.data;

    // A rename must not collide with another of the caller's markers.
    if (d.name !== undefined && d.name !== existing.name) {
      const clash = await prisma.biomarker.findFirst({
        where: { userId: user.id, name: d.name },
        select: { id: true },
      });
      if (clash) {
        return apiError("A biomarker with this name already exists", 409, {
          errorCode: "labs.biomarker.duplicate",
        });
      }
    }

    const unitChanges =
      d.unit !== undefined && !sameLabUnit(d.unit, existing.unit);
    const namesFirstUnit = unitChanges && markerHasNoUnit(existing.unit);
    const unitsBefore = await unitsOf(prisma, user.id, id);
    let change: MarkerUnitChange | null = null;
    if (d.unit !== undefined && unitChanges && !namesFirstUnit) {
      const planned = await planUnitChange(user.id, existing, unitsBefore, {
        ...d,
        unit: d.unit,
      });
      if ("error" in planned) return planned.error;
      change = planned.change;
    }
    const bounds = boundsInMarkerUnit(existing, unitsBefore, d, change);
    if (!bounds) return markerMoved();
    d.lowerBound = bounds.lowerBound;
    d.upperBound = bounds.upperBound;
    if (namesFirstUnit && d.confirmUnitStamp !== true) {
      const unconfirmed = await askBeforeStamp(user.id, id);
      if (unconfirmed) return unconfirmed;
    }

    // v1.43 — the aliases, when sent, become the marker's whole set. A
    // spelling another marker already answers to (its name or one of its
    // aliases) is refused rather than silently moved.
    if (d.aliases !== undefined) {
      const conflict = await findAliasConflict(prisma, user.id, id, d.aliases);
      if (conflict) {
        return apiError("Another biomarker already answers to this name", 409, {
          errorCode: "labs.biomarker.alias.taken",
          alias: conflict.alias,
          biomarkerId: conflict.biomarkerId,
        });
      }
    }

    const units = unitsForEdit(id, d, existing.unit, unitChanges, change);
    if (!units.ok) return units.error;

    // Build `data` field-by-field. `undefined` → leave the column untouched;
    // an explicit `null` on `context` / `panel` / a bound clears it.
    const data: Prisma.BiomarkerUncheckedUpdateInput = {};
    if (d.name !== undefined) data.name = d.name;
    if (d.unit !== undefined) data.unit = d.unit;
    if (unitChanges && !namesFirstUnit) data.unitChangedAt = new Date();
    if (d.lowerBound !== undefined) data.lowerBound = d.lowerBound;
    if (d.upperBound !== undefined) data.upperBound = d.upperBound;
    if (d.panel !== undefined) data.panel = d.panel;
    if (d.hidden !== undefined) data.hidden = d.hidden;
    // The analyte a marker is follows from its name and unit, the same match
    // the creation paths use. A rename must move it, or a marker renamed from
    // "Glucose" to "Cholesterol" would keep converting readings with the
    // glucose factor; a name that now matches nothing clears it.
    if (d.name !== undefined || d.unit !== undefined) {
      data.analyteKey = matchAnalyteKey({
        name: d.name ?? existing.name,
        unit: d.unit ?? existing.unit,
      });
    }

    const unitless = dropUnitlessBounds(
      existing.unit,
      unitChanges && change === null,
      d,
      data,
    );
    // The range moves with the numbers; a bound the edit sends is already in
    // the new unit.
    const stored = change ?? existing;
    if (change && d.lowerBound === undefined) {
      data.lowerBound = change.lowerBound;
    }
    if (change && d.upperBound === undefined) {
      data.upperBound = change.upperBound;
    }
    // Inverted-range guard for a PARTIAL bound update. The schema refine only
    // fires when both bounds arrive together; moving a single bound past the
    // row's existing other bound would otherwise persist an inverted window.
    // Merge effective bounds (parsed when present, else stored) and 422 when
    // both resolve to concrete numbers with low > high.
    if (
      isInvertedRange(
        effectiveBound(d.lowerBound, unitless ? null : stored.lowerBound),
        effectiveBound(d.upperBound, unitless ? null : stored.upperBound),
      )
    ) {
      return apiError("lowerBound must not exceed upperBound", 422, {
        errorCode: "labs.biomarker.update.referenceRangeInvalid",
      });
    }
    if (d.context !== undefined) {
      data.contextEncrypted = d.context
        ? encryptContextToBytes(d.context)
        : null;
    }

    const aliasesBefore =
      (await aliasNamesByMarker(prisma, user.id, [existing])).get(id) ?? [];
    const written = await writeEdit(user.id, existing, {
      data,
      namesFirstUnit,
      aliases: d.aliases,
      units: units.units,
      unitsBefore,
      change,
    });
    if (!written) {
      return markerMoved();
    }
    const { updated, restamped, reconverted } = written;
    const aliasesAfter =
      (await aliasNamesByMarker(prisma, user.id, [updated])).get(id) ?? [];
    const unitsAfter = await unitsOf(prisma, user.id, id);
    invalidateUserHealthScore(user.id);

    await auditLog("biomarker.update", {
      userId: user.id,
      ipAddress: getClientIp(request),
      // C4, and this is the edit that needs it most: a reference range
      // recolours every reading under it, so the error is silent. The feed has
      // to show the range that was there before. The context note is named and
      // never quoted; it is encrypted on the row.
      details: {
        biomarkerId: id,
        // How many stored numbers took the unit a marker without one was given.
        ...(restamped > 0 ? { restampedReadings: restamped } : {}),
        // How many stored numbers a new or corrected factor wrote again.
        ...(reconverted > 0 ? { reconvertedReadings: reconverted } : {}),
        ...overwriteDetails({
          before: auditedMarker(existing, unitsBefore),
          after: auditedMarker(updated, unitsAfter),
          redacted: [
            ...(d.context !== undefined ? ["context"] : []),
            // Named, not quoted: the spellings are the person's own text.
            ...(aliasesBefore.join("\n") !== aliasesAfter.join("\n")
              ? ["aliases"]
              : []),
          ],
        }),
      },
    });

    annotate({
      action: { name: "labs.biomarker.update" },
      meta: {
        biomarkerId: id,
        restampedReadings: restamped,
        reconvertedReadings: reconverted,
      },
    });

    return apiSuccess(serialiseBiomarker(updated, aliasesAfter, unitsAfter));
  },
);

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    // The same record-scoped labs authority as the PUT above. A bare
    // `requireAuth()` here held the one destructive biomarker write to a
    // weaker gate than the edit beside it: no labs domain, no grant level.
    const { user } = await requireRecordAuth("manage", "labs");
    const { id } = await params;

    const existing = await prisma.biomarker.findFirst({ where: { id } });
    if (!existing || existing.userId !== user.id) {
      return apiError("Biomarker not found", 404);
    }

    // Hard delete the marker AND its readings in one transaction. Deleting a
    // biomarker is a deliberate "remove this and its history" action, so the
    // readings go with it rather than lingering as orphaned, unlinked rows.
    // Every leg is userId-narrowed so a cross-user id can never reach another
    // account's data. A reading imported from Health Records leaves its
    // identity in the import ledger first, so the next export or resend does
    // not write it again.
    const removedReadings = await prisma.$transaction(async (tx) => {
      // First, like every edit of the marker: a unit change holds the marker
      // and then its readings, and the other order would deadlock with it.
      if ((await lockMarker(tx, user.id, id)) === undefined) return null;
      const where = { userId: user.id, biomarkerId: id };
      await retireLabImportKeys(tx, user.id, where);
      const removed = await tx.labResult.deleteMany({ where });
      await tx.biomarker.delete({ where: { id } });
      return removed;
    });
    if (!removedReadings) return apiError("Biomarker not found", 404);
    invalidateUserHealthScore(user.id);

    await auditLog("biomarker.delete", {
      userId: user.id,
      ipAddress: getClientIp(request),
      // C3: a hard delete files what it destroyed — the marker's name, unit,
      // and how many readings went with it — so the owner's feed can say what
      // a manager removed, not just an id that now points at nothing.
      details: {
        biomarkerId: id,
        ...destroyedDetails({
          model: "Biomarker",
          id,
          label: existing.name,
          effectiveAt: existing.createdAt,
          extra: {
            unit: existing.unit,
            readingCount: removedReadings.count,
          },
        }),
      },
    });

    annotate({
      action: { name: "labs.biomarker.delete" },
      meta: { biomarkerId: id },
    });

    return apiSuccess({ deleted: true });
  },
);
