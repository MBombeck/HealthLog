import { NextRequest } from "next/server";

import type { Prisma } from "@/generated/prisma/client";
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
import {
  checkMarkerUnits,
  lockMarker,
  replaceMarkerUnits,
  unitsByMarker,
  unitsOf,
} from "@/lib/labs/biomarker-units";
import { reconvertMarkerReadings } from "@/lib/labs/marker-unit-reconvert";
import { mergedInto } from "@/lib/labs/biomarker-merge";
import { encryptContextToBytes } from "@/lib/labs/biomarker-store";
import { matchAnalyteKey } from "@/lib/labs/analyte-match";
import { DIMENSIONLESS_UNIT, markerHasNoUnit } from "@/lib/labs/dimensionless";
import {
  convertLabValue,
  type MarkerUnitFactor,
} from "@/lib/labs/unit-conversion/convert";
import { sameLabUnit } from "@/lib/labs/unit-normalise";
import { annotate } from "@/lib/logging/context";
import { computeLabTrend } from "@/lib/labs/lab-trend";
import { retireLabImportKeys } from "@/lib/labs/fhir-import/import-keys";

/** Upper bound on readings the trend line reads. */
const LAB_TREND_READ_CAP = 2000;
import { updateBiomarkerSchema } from "@/lib/validations/biomarkers";
import { effectiveBound, isInvertedRange } from "@/lib/validations/labs";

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
    if (r.value === null) return [];
    if (sameLabUnit(r.unit, marker.unit)) {
      return [{ takenAt: r.takenAt, value: r.value }];
    }
    const converted = convertLabValue({
      analyteKey: marker.analyteKey,
      value: r.value,
      from: r.unit,
      to: marker.unit,
      markerUnits: units,
    });
    return converted.ok ? [{ takenAt: r.takenAt, value: converted.value }] : [];
  });
}

/**
 * A marker without a unit (minted from a text result, or the unity) holds a
 * range that came with no unit. Given a real unit, those numbers are not a
 * window in it, so they give way to the bounds the edit sends, or to none:
 * the rule the first numeric import reading follows (`adoptFirstNumericUnit`).
 * Moving to the unity keeps them. Sets the cleared bounds on `data` and says
 * whether the stored ones are gone.
 */
function dropUnitlessBounds(
  storedUnit: string,
  edit: {
    unit?: string;
    lowerBound?: number | null;
    upperBound?: number | null;
  },
  data: Record<string, unknown>,
): boolean {
  if (edit.unit === undefined) return false;
  if (!markerHasNoUnit(storedUnit) || markerHasNoUnit(edit.unit)) return false;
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
 * from the marker, and the stored numbers are in the old unit. A change while
 * numeric readings exist would relabel history without converting a single
 * value, so it is refused. Only live readings count (`liveNumericReadings`).
 *
 * Only a real change is one: another spelling of the same unit relabels
 * nothing, and the caller does not ask. And only numbers lock it: a text
 * result ("negative") carries no value the unit could misstate.
 *
 * A marker without a unit (empty, or the unity) is not locked and never gets
 * here. Its numbers state no unit, so there is none to convert from: naming
 * one is the person's statement about every number the marker holds, and
 * those readings take it with the marker (`stampFirstUnit`). Older reports
 * that printed a count bare and newer ones that print its unit meet this way
 * (#1785). Once it has a real unit the lock holds as for any other.
 */
async function refuseLockedUnit(userId: string, biomarkerId: string) {
  const readingCount = await prisma.labResult.count({
    where: liveNumericReadings(userId, biomarkerId),
  });
  if (readingCount === 0) return null;
  annotate({
    action: { name: "labs.biomarker.update.unit-locked" },
    meta: { biomarkerId, readingCount },
  });
  return apiError(
    "The unit of a biomarker with readings cannot be changed",
    422,
    { errorCode: "biomarkers.unit.locked", readingCount },
  );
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

/**
 * The further units an edit stores: the set it sends, checked against the unit
 * the marker has after the edit, or none when the unit changes without them
 * (every factor pointed into the old unit). Null leaves the stored set alone.
 */
function unitsForEdit(
  id: string,
  edit: { unit?: string; units?: { unit: string; factor: number }[] },
  storedUnit: string,
  unitChanges: boolean,
):
  | { ok: true; units: { unit: string; factor: number }[] | null }
  | { ok: false; error: Response } {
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
      onInvalid: (error) => {
        const auditIssues = sanitiseZodIssues(error.issues, {
          stripValuesFromMessage: true,
        });
        // v1.37.0 — through `auditLog()` rather than a bare `prisma.auditLog
        // .create`, because that helper is the only writer that stamps
        // `actorUserId`. Filed under the resolved record either way; without
        // the stamp a manager's malformed payload would read as the owner's own.
        void auditLog("labs.biomarker.update.validation-failed", {
          userId: user.id,
          details: { issues: auditIssues, biomarkerId: id },
        }).catch(() => {
          /* swallow — the 422 response is the contract */
        });
      },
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
    if (unitChanges && !namesFirstUnit) {
      const locked = await refuseLockedUnit(user.id, id);
      if (locked) return locked;
    }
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

    const units = unitsForEdit(id, d, existing.unit, unitChanges);
    if (!units.ok) return units.error;

    // Build `data` field-by-field. `undefined` → leave the column untouched;
    // an explicit `null` on `context` / `panel` / a bound clears it.
    const data: Record<string, unknown> = {};
    if (d.name !== undefined) data.name = d.name;
    if (d.unit !== undefined) data.unit = d.unit;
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

    const unitless = dropUnitlessBounds(existing.unit, d, data);
    // Inverted-range guard for a PARTIAL bound update. The schema refine only
    // fires when both bounds arrive together; moving a single bound past the
    // row's existing other bound would otherwise persist an inverted window.
    // Merge effective bounds (parsed when present, else stored) and 422 when
    // both resolve to concrete numbers with low > high.
    if (
      isInvertedRange(
        effectiveBound(d.lowerBound, unitless ? null : existing.lowerBound),
        effectiveBound(d.upperBound, unitless ? null : existing.upperBound),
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
    const unitsBefore = await unitsOf(prisma, user.id, id);
    let restamped = 0;
    let reconverted = 0;
    const updated = await prisma.$transaction(async (tx) => {
      // An edit that sends no column of the marker itself (units only) writes
      // no row of it, so nothing would hold two such edits apart.
      await lockMarker(tx, user.id, id);
      const row = await tx.biomarker.update({ where: { id }, data });
      if (namesFirstUnit) {
        restamped = await stampFirstUnit(tx, user.id, id, row.unit);
      }
      if (d.aliases !== undefined) {
        await replaceAliases(tx, user.id, row, d.aliases);
      }
      if (units.units) {
        await replaceMarkerUnits(tx, user.id, id, units.units);
        reconverted = await reconvertMarkerReadings(
          tx,
          user.id,
          row,
          units.units,
        );
      }
      return row;
    });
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
      const where = { userId: user.id, biomarkerId: id };
      await retireLabImportKeys(tx, user.id, where);
      const removed = await tx.labResult.deleteMany({ where });
      await tx.biomarker.delete({ where: { id } });
      return removed;
    });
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
            readingCount: removedReadings?.count ?? 0,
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
