import { NextRequest } from "next/server";

import { withMarkerUnits } from "@/lib/labs/biomarker-units";
import { valueRangeRefusal } from "@/lib/labs/value-range-refusal";
import { resolveStoredTimezone } from "@/lib/tz/resolver";
import { Prisma, type LabResult } from "@/generated/prisma/client";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import {
  apiError,
  apiSuccess,
  getClientIp,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import { overwriteDetails } from "@/lib/sharing/audit-details";
import { prisma } from "@/lib/db";
import { invalidateUserHealthScore } from "@/lib/cache/invalidate";
import {
  resolveLabReading,
  type ResolvedBiomarker,
  serialiseLabResult,
  serialiseLabResultDetail,
  shownResultText,
  unitIsMissing,
} from "@/lib/labs/serialise";
import { numbersForEdit } from "@/lib/labs/reading-edit";
import { UNIT_MOVED_MESSAGE } from "@/lib/labs/unit-moved";
import { sameLabUnit } from "@/lib/labs/unit-normalise";
import { decryptNoteFromBytes, encryptNoteToBytes } from "@/lib/labs/store";
import { annotate } from "@/lib/logging/context";
import { withRelated } from "@/lib/links/related";
import {
  effectiveBound,
  isInvertedRange,
  updateLabResultSchema,
} from "@/lib/validations/labs";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

/**
 * v1.17.1 — single lab-result resource (`/api/labs/{id}`).
 *
 * GET returns the row including its decrypted note (the detail view is the
 * one place the plaintext note surfaces). PUT applies a partial edit
 * (`data` built field-by-field; an explicit `null` clears `panel` / `note` /
 * a reference bound, an omitted key leaves it untouched). DELETE soft-deletes
 * by stamping `deletedAt`. Cross-user rows surface as 404 (existence sealed).
 *
 * v1.18.1 — when the row links a `Biomarker`, the response resolves the
 * canonical name / unit / range from the catalog (server-authoritative). The
 * legacy per-row free-text fields stay editable for an unlinked row.
 */

type RouteParams = { params: Promise<{ id: string }> };

const biomarkerSelect = {
  id: true,
  name: true,
  unit: true,
  lowerBound: true,
  upperBound: true,
  panel: true,
  analyteKey: true,
  unitChangedAt: true,
} as const;

function toResolved(
  bm: {
    id: string;
    name: string;
    unit: string;
    lowerBound: number | null;
    upperBound: number | null;
    panel: string | null;
    analyteKey: string | null;
    unitChangedAt: Date | null;
  } | null,
): ResolvedBiomarker | null {
  return bm ?? null;
}

export const GET = apiHandler(
  async (_request: NextRequest, { params }: RouteParams) => {
    const { user, grantId } = await requireRecordAuth("read", "labs");
    const { id } = await params;

    const row = await prisma.labResult.findFirst({
      where: { id, deletedAt: null },
      include: { biomarker: { select: biomarkerSelect } },
    });
    if (!row || row.userId !== user.id) {
      return apiError("Lab result not found", 404);
    }

    annotate({ action: { name: "labs.get" }, meta: { labResultId: id } });
    const [linked] = await withMarkerUnits(prisma, user.id, [row]);

    return apiSuccess(
      await withRelated(
        prisma,
        serialiseLabResultDetail(
          row,
          toResolved(linked.biomarker),
          row.noteEncrypted ? decryptNoteFromBytes(row.noteEncrypted) : null,
        ),
        { userId: user.id, grantId, kind: "labResult", id },
      ),
    );
  },
);

/**
 * v1.18.9 — a row keeps its type. Editing `value` on a qualitative row or
 * `valueText` on a numeric row would either leave both columns populated or
 * strand the row in an ambiguous state. The cross-type edit is refused with a
 * 422; types are switched by deleting and re-adding.
 */
function crossTypeRefusal(
  existing: { valueText: string | null },
  d: { value?: unknown; valueText?: unknown },
) {
  const rowIsQualitative = existing.valueText !== null;
  if (rowIsQualitative && d.value !== undefined) {
    return apiError(
      "This is a qualitative reading. Edit its result text, not a numeric value",
      422,
      { errorCode: "labs.update.qualitativeExpected" },
    );
  }
  if (!rowIsQualitative && d.valueText !== undefined) {
    return apiError(
      "This is a numeric reading. Edit its value, not a qualitative result",
      422,
      { errorCode: "labs.update.numericExpected" },
    );
  }
  return null;
}

/** The fields of a reading the edit's audit row shows before and after. */
function auditedReading(row: LabResult) {
  return {
    analyte: row.analyte,
    value: row.value,
    valueText: row.valueText,
    unit: row.unit,
    panel: row.panel,
    referenceLow: row.referenceLow,
    referenceHigh: row.referenceHigh,
    sourceReferenceLow: row.sourceReferenceLow,
    sourceReferenceHigh: row.sourceReferenceHigh,
    sourceReferenceText: row.sourceReferenceText,
    takenAt: row.takenAt,
  };
}

/**
 * Write the edit onto the reading while it still has the unit it was read
 * with. Null when a unit change of its marker committed in between: that
 * converted the reading, and the typed number is not in the new unit.
 */
async function updateUnmoved(
  existing: { id: string; unit: string },
  data: Prisma.LabResultUncheckedUpdateInput,
) {
  try {
    return await prisma.labResult.update({
      where: { id: existing.id, unit: existing.unit },
      data,
      include: { biomarker: { select: biomarkerSelect } },
    });
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2025"
    ) {
      return null;
    }
    throw err;
  }
}

/**
 * Put the edited number on `data`. A number the person typed is no longer the
 * conversion of what the report printed, so the "converted from" record would
 * now be wrong and goes, or becomes what was typed when that was converted.
 * Only a CHANGED value says so: a client that sends the whole form back with
 * the value untouched (the web edit dialog does) must not erase the record.
 * Both sides are plain numbers (`value` is a Float column).
 *
 * The printed range text belonged to the printed value and is written in the
 * report's unit. With that unit replaced nothing would say so, and every
 * reader would present it as the marker unit's window, so it goes with the
 * record (the returned true). The bounds stay: they were converted with the
 * value and are already in the marker's unit.
 */
function writeValue(
  existing: {
    sourceReferenceText: string | null;
    biomarker: { unit: string } | null;
  },
  base: {
    unit: string;
    value: number | null;
    sourceValue: number | null;
    sourceUnit: string | null;
  },
  value: number,
  typed: {
    source: { sourceValue: number; sourceUnit: string } | null;
    namesUnit: boolean;
  },
  data: Record<string, unknown>,
): boolean {
  data.value = value;
  // The printed text is in the unit the reading just got; it stays.
  if (typed.namesUnit) {
    Object.assign(data, typed.source, { unit: existing.biomarker?.unit });
    return false;
  }
  const hadSource = base.sourceValue !== null || base.sourceUnit !== null;
  if (value === base.value || (!hadSource && !typed.source)) return false;
  data.sourceValue = typed.source?.sourceValue ?? null;
  data.sourceUnit = typed.source?.sourceUnit ?? null;
  const textStays = base.sourceUnit === null && !typed.source;
  if (textStays || existing.sourceReferenceText === null) return false;
  data.sourceReferenceText = null;
  return true;
}

/** The marker's unit changed since the reading was opened. */
function markerMoved() {
  return apiError(UNIT_MOVED_MESSAGE, 409, {
    errorCode: "biomarkers.unit.moved",
  });
}

/** The unit named for a reading stored without one leads nowhere. */
function unitDoesNotFit(
  readingUnit: string | undefined,
  marker: { name: string; unit: string } | null,
) {
  return apiError(
    `The reading is in ${readingUnit}, but ${marker?.name} is tracked in ${marker?.unit}.`,
    422,
    { errorCode: "labs.unit.mismatch", markerUnit: marker?.unit, readingUnit },
  );
}

export const PUT = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    // v1.37.0 — MANAGE. Correcting a transcribed lab result is the ordinary
    // reason somebody manages a record; the previous numbers ride the audit
    // row below.
    const { user } = await requireRecordAuth("manage", "labs");
    const { id } = await params;

    const existing = await prisma.labResult.findFirst({
      where: { id, deletedAt: null },
      include: {
        biomarker: { select: biomarkerSelect },
      },
    });
    if (!existing || existing.userId !== user.id) {
      return apiError("Lab result not found", 404, {
        errorCode: "labs.result.notFound",
      });
    }

    const parsed = await parseJsonBody(
      request,
      updateLabResultSchema(await resolveStoredTimezone(user.timezone)),
      {
        maxBytes: 16 * 1024,
        action: "labs.update.validation-failed",
        countIssues: true,
        meta: { labResultId: id },
        errorCode: "labs.update.invalid",
        onInvalid: (error) => {
          const auditIssues = sanitiseZodIssues(error.issues, {
            stripValuesFromMessage: true,
          });
          // Through `auditLog()`, the only writer that stamps `actorUserId`: without
          // it a manager's malformed payload reads as the owner's own.
          fireAndForget(
            () =>
              auditLog("labs.update.validation-failed", {
                userId: user.id,
                details: { issues: auditIssues, labResultId: id },
              }),
            { action: "audit.log.write" },
          );
        },
      },
    );
    if (!parsed.ok) return parsed.error;

    const d = parsed.data;

    // A reading linked to a catalog marker resolves its name / unit / range
    // FROM the biomarker (server-authoritative). Editing those catalog-owned
    // fields on a linked row is meaningless — they would persist as stale
    // historical columns the serialiser ignores. Reject the attempt with a
    // 422 rather than silently no-op, so the client never believes an edit
    // landed. Edit such fields on the Biomarker itself instead.
    //
    // `sourceReference*` is deliberately NOT on that list. The catalog band is
    // a property of the marker; the source window is a property of THIS
    // reading — it is what one report printed beside one value — so it is
    // editable on a linked row and there is nothing on the biomarker to edit
    // it on instead.
    //
    // A `unit` beside a value is not an edit: it says which unit the number
    // was typed in, and is checked below. On its own it names the unit of a
    // reading that was stored without one.
    const isLinked = existing.biomarkerId !== null;
    const statesUnit =
      isLinked &&
      (d.value !== undefined ||
        d.valueText !== undefined ||
        d.sourceReferenceLow !== undefined ||
        d.sourceReferenceHigh !== undefined ||
        unitIsMissing(existing, existing.biomarker));
    const typedIn = statesUnit ? d.unit : undefined;
    if (typedIn !== undefined) delete d.unit;
    if (
      isLinked &&
      (d.analyte !== undefined ||
        d.unit !== undefined ||
        d.panel !== undefined ||
        d.referenceLow !== undefined ||
        d.referenceHigh !== undefined)
    ) {
      return apiError(
        "analyte / unit / panel / reference range are resolved from the linked biomarker and cannot be edited on a linked reading",
        422,
        { errorCode: "labs.update.linkedFieldsImmutable" },
      );
    }

    // A text result stored under another unit than its marker's is shown with
    // that unit ("<0.5 mg/dL"); sent back untouched it stays as stored.
    if (d.valueText === shownResultText(existing, existing.biomarker)) {
      delete d.valueText;
    }
    const crossType = crossTypeRefusal(existing, d);
    if (crossType) return crossType;

    // Build `data` field-by-field. `undefined` → leave the column untouched;
    // an explicit `null` on `panel` / `note` / a reference bound clears it.
    // A reading linked to a catalog marker is edited via VALUE / takenAt /
    // note here; its name / unit / range stay resolved from the biomarker.
    const data: Record<string, unknown> = {};
    const base = await writeAsShown(existing, user.id, d, data);
    const typed = await numbersForEdit(
      prisma,
      base,
      existing.biomarker,
      d,
      typedIn,
    );
    if (!typed.ok) {
      return typed.reason === "moved"
        ? markerMoved()
        : unitDoesNotFit(typedIn, existing.biomarker);
    }
    Object.assign(d, typed.numbers, typed.textUnit && { unit: typed.textUnit });
    if (d.panel !== undefined) data.panel = d.panel;
    if (d.analyte !== undefined) data.analyte = d.analyte;
    // Set when a changed value retires its printed range text (see below).
    let dropPrintedText = false;
    if (d.value !== undefined) {
      const refused = valueRangeRefusal(existing.analyte, d.value, existing);
      if (refused) return refused;
      dropPrintedText = writeValue(existing, base, d.value, typed, data);
    }
    // v1.18.9 — qualitative edit. A row stays single-typed: editing `value` on a
    // qualitative row (or `valueText` on a numeric row) crosses the row's type
    // and is rejected below. An edit of the matching field updates in place.
    if (d.valueText !== undefined) data.valueText = d.valueText;
    if (d.unit !== undefined) data.unit = d.unit;
    if (d.referenceLow !== undefined) data.referenceLow = d.referenceLow;
    if (d.referenceHigh !== undefined) data.referenceHigh = d.referenceHigh;
    if (d.sourceReferenceLow !== undefined) {
      data.sourceReferenceLow = d.sourceReferenceLow;
    }
    if (d.sourceReferenceHigh !== undefined) {
      data.sourceReferenceHigh = d.sourceReferenceHigh;
    }
    // A whole-form echo of the old printed text does not bring it back once the
    // value change retired it; a text that differs is a new statement and wins.
    if (
      d.sourceReferenceText !== undefined &&
      !(
        dropPrintedText &&
        d.sourceReferenceText === existing.sourceReferenceText
      )
    ) {
      data.sourceReferenceText = d.sourceReferenceText;
    }
    if (d.takenAt !== undefined) data.takenAt = d.takenAt;

    // Inverted-range guard for a PARTIAL bound update. The schema-level
    // refine only fires when both bounds arrive in one request; a request
    // that moves a single bound below/above the row's existing other bound
    // would otherwise persist an inverted range. Merge the effective bounds
    // (parsed value when present, else the stored value) and 422 when both
    // resolve to concrete numbers with low > high.
    if (
      isInvertedRange(
        effectiveBound(d.referenceLow, existing.referenceLow),
        effectiveBound(d.referenceHigh, existing.referenceHigh),
      )
    ) {
      return apiError("referenceLow must not exceed referenceHigh", 422, {
        errorCode: "labs.update.referenceRangeInvalid",
      });
    }
    // The same partial-update hole exists on the source window, and closes the
    // same way.
    if (
      isInvertedRange(
        effectiveBound(d.sourceReferenceLow, base.sourceReferenceLow),
        effectiveBound(d.sourceReferenceHigh, base.sourceReferenceHigh),
      )
    ) {
      return apiError(
        "sourceReferenceLow must not exceed sourceReferenceHigh",
        422,
        { errorCode: "labs.update.sourceReferenceRangeInvalid" },
      );
    }
    if (d.note !== undefined) {
      data.noteEncrypted = d.note ? encryptNoteToBytes(d.note) : null;
    }

    const updated = await updateUnmoved(existing, data);
    if (!updated) return markerMoved();
    invalidateUserHealthScore(user.id);

    await auditLog("labResult.update", {
      userId: user.id,
      ipAddress: getClientIp(request),
      // The replaced result. The note is named and never quoted: it is
      // encrypted on the row.
      details: {
        labResultId: id,
        ...overwriteDetails({
          before: auditedReading(existing),
          after: auditedReading(updated),
          redacted: d.note !== undefined ? ["note"] : [],
        }),
      },
    });

    annotate({ action: { name: "labs.update" }, meta: { labResultId: id } });

    return apiSuccess(
      serialiseLabResult(updated, toResolved(updated.biomarker)),
    );
  },
);

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    // v1.37.0 — MANAGE. Soft-delete with `labs/restore` beside it, so the
    // reading is reconstructable from the row itself.
    const { user } = await requireRecordAuth("manage", "labs");
    const { id } = await params;

    const existing = await prisma.labResult.findFirst({
      where: { id, deletedAt: null },
    });
    if (!existing || existing.userId !== user.id) {
      return apiError("Lab result not found", 404);
    }

    // Soft-delete: stamp `deletedAt`. Every read filters `deletedAt: null`,
    // so the row is invisible from here on. A re-delete is idempotent.
    await prisma.labResult.update({
      where: { id },
      data: { deletedAt: new Date() },
    });
    invalidateUserHealthScore(user.id);

    await auditLog("labResult.delete", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: { labResultId: id },
    });

    annotate({ action: { name: "labs.delete" }, meta: { labResultId: id } });

    return apiSuccess({ deleted: true });
  },
);

/**
 * An older linked reading stored in another unit than its marker's is shown
 * converted into the marker's (`resolveLabReading`), so a value or window
 * typed against it is in the marker's unit. When the edit touches either, the
 * whole reading is written as it is shown (into `data`), and the edit starts
 * from that; the reading as stored otherwise.
 */
async function writeAsShown<
  Row extends Parameters<typeof resolveLabReading>[0],
>(
  existing: Row,
  userId: string,
  d: {
    value?: number;
    sourceReferenceLow?: number | null;
    sourceReferenceHigh?: number | null;
  },
  data: Record<string, unknown>,
): Promise<Row> {
  if (
    existing.biomarkerId === null ||
    existing.value === null ||
    (d.value === undefined &&
      d.sourceReferenceLow === undefined &&
      d.sourceReferenceHigh === undefined)
  ) {
    return existing;
  }
  const marker = await prisma.biomarker.findFirst({
    where: { id: existing.biomarkerId, userId },
    select: biomarkerSelect,
  });
  if (!marker) return existing;
  const [linked] = await withMarkerUnits(prisma, userId, [
    { unit: existing.unit, value: existing.value, biomarker: marker },
  ]);
  const reading = resolveLabReading(existing, linked.biomarker);
  if (!reading.onMarkerScale || sameLabUnit(existing.unit, reading.unit)) {
    return existing;
  }
  const shown = {
    unit: marker.unit,
    value: reading.value,
    sourceValue: reading.sourceValue,
    sourceUnit: reading.sourceUnit,
    sourceReferenceLow: reading.sourceReferenceLow,
    sourceReferenceHigh: reading.sourceReferenceHigh,
  };
  data.unit = shown.unit;
  data.value = shown.value;
  data.sourceValue = shown.sourceValue;
  data.sourceUnit = shown.sourceUnit;
  data.sourceReferenceLow = shown.sourceReferenceLow;
  data.sourceReferenceHigh = shown.sourceReferenceHigh;
  return { ...existing, ...shown };
}
