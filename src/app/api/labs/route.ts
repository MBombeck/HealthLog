import { textContains } from "@/lib/db-like";
import { resolveStoredTimezone } from "@/lib/tz/resolver";
import { NextRequest } from "next/server";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import {
  apiError,
  apiSuccess,
  getClientIp,
  returnAllZodIssues,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import { prisma } from "@/lib/db";
import { invalidateUserHealthScore } from "@/lib/cache/invalidate";
import { withIdempotency } from "@/lib/idempotency";
import { satisfyAfterEntry } from "@/lib/measurement-reminders/satisfy-due";
import { emitDataArrival } from "@/lib/arrivals/emit-shared";
import { resolveOrMintBiomarker } from "@/lib/labs/biomarker-store";
import { withMarkerUnits } from "@/lib/labs/biomarker-units";
import { isDimensionlessUnit, unitNotStated } from "@/lib/labs/dimensionless";
import { unitToStore } from "@/lib/labs/unit-moved";
import { valueRangeRefusal } from "@/lib/labs/value-range-refusal";
import {
  readingInMarkerUnit,
  type ReadingRefusal,
} from "@/lib/labs/reading-conversion";
import {
  type ResolvedBiomarker,
  serialiseLabResult,
} from "@/lib/labs/serialise";
import { linkTargets } from "@/lib/links";
import { grantIdAllows } from "@/lib/sharing/grant-access";
import { encryptNoteToBytes } from "@/lib/labs/store";
import { annotate } from "@/lib/logging/context";
import {
  createLabResultSchema,
  listLabResultsSchema,
} from "@/lib/validations/labs";
import { readingKind } from "@/lib/labs/marker-name-match";

/**
 * v1.17.1 — structured lab-result store (`/api/labs`).
 *
 * Module gate: unlike `/api/illness/*` (gated, every route 403s when the
 * module is off), Labs is intentionally NOT server-gated. The Labs module
 * toggle is a UX-only nav/visibility preference — the data is always
 * owner-scoped and safe to read/write, and the Vorsorge lab-panel reminder
 * + doctor-report PDF read these rows regardless of the nav toggle. Gating
 * here would 403 those legitimate cross-feature reads. Deliberate opt-out.
 *
 * GET lists the caller's live results with optional biomarker / analyte /
 * panel / date filters. POST records a single reading. `userId` is always
 * narrowed from the session — never a body field — and the write `data`
 * object is built field-by-field (no mass assignment). The free-text note,
 * when present, is AES-256-GCM encrypted into the `noteEncrypted` Bytes
 * column before write.
 *
 * v1.18.1 — structured entry: when the body carries a `biomarkerId`, the row
 * links the user-scoped catalog marker and the response resolves its unit +
 * reference range FROM the biomarker (server-authoritative). A free-text body
 * (no `biomarkerId`) resolves-or-mints a catalog marker by
 * `(userId, lower(analyte))`, so NO row ever persists unlinked — every reading
 * is editable + detail-navigable, and the boot-time backfill becomes a pure
 * pre-upgrade migration. The web + iOS clients render the resolved DTO and
 * never recompute.
 */

/** Map the joined biomarker (or null) into the resolver's shape. */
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

export const GET = apiHandler(async (request: NextRequest) => {
  const { user } = await requireRecordAuth("read", "labs");

  const params = Object.fromEntries(request.nextUrl.searchParams);
  const parsed = listLabResultsSchema.safeParse(params);
  if (!parsed.success) {
    annotate({
      action: { name: "labs.list.validation-failed" },
      meta: { issue_count: parsed.error.issues.length },
    });
    return returnAllZodIssues(parsed.error, 422);
  }

  const { biomarkerId, analyte, panel, q, from, to, limit, offset, sortDir } =
    parsed.data;

  const where = {
    userId: user.id,
    deletedAt: null,
    ...(biomarkerId && { biomarkerId }),
    ...(panel && { panel }),
    // By the marker's name as well as the printed one: the answer names a
    // reading by its marker, and a link or a search asks for that name.
    AND: [
      ...(analyte
        ? [{ OR: [{ analyte }, { biomarker: { name: analyte } }] }]
        : []),
      ...(q
        ? [
            {
              OR: [
                { analyte: textContains(q) },
                { panel: textContains(q) },
                { biomarker: { name: textContains(q) } },
                {
                  biomarker: { aliases: { some: { name: textContains(q) } } },
                },
              ],
            },
          ]
        : []),
    ],
    ...(from || to
      ? {
          takenAt: {
            ...(from && { gte: from }),
            ...(to && { lte: to }),
          },
        }
      : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.labResult.findMany({
      where,
      // Unique tiebreaker: `takenAt` is a day-resolution timestamp, so a
      // panel drawn in one sitting ties across every analyte in it. Offset
      // paging over a non-unique sort key can repeat a row on one page and
      // drop another, invisibly to both sides.
      orderBy: [{ takenAt: sortDir }, { id: sortDir }],
      take: limit,
      skip: offset,
      include: {
        biomarker: {
          select: {
            id: true,
            name: true,
            unit: true,
            lowerBound: true,
            upperBound: true,
            panel: true,
            analyteKey: true,
            unitChangedAt: true,
          },
        },
      },
    }),
    prisma.labResult.count({ where }),
  ]);

  annotate({
    action: { name: "labs.list" },
    meta: { total, limit, offset },
  });

  return apiSuccess({
    results: (await withMarkerUnits(prisma, user.id, rows)).map((row) =>
      serialiseLabResult(row, toResolved(row.biomarker)),
    ),
    meta: { total, limit, offset },
  });
});

export const POST = apiHandler(withIdempotency<[NextRequest]>(postLabResult));

/**
 * The audit breadcrumb of a refused create. Free-text `analyte` / `unit` /
 * `note` could land verbatim in a Zod issue message, so values are stripped
 * from it. Through `auditLog()`, the only writer that stamps
 * `actorUserId`: a bare `prisma.auditLog.create` files a delegate's malformed
 * payload as if the owner had typed it.
 */
function auditInvalidCreate(
  userId: string,
  issues: Parameters<typeof sanitiseZodIssues>[0],
): void {
  const auditIssues = sanitiseZodIssues(issues, {
    stripValuesFromMessage: true,
  });
  fireAndForget(
    () =>
      auditLog("labs.create.validation-failed", {
        userId,
        details: { issues: auditIssues },
      }),
    { action: "audit.log.write" },
  );
}

async function postLabResult(request: NextRequest) {
  // A delegated write. The free-text path may MINT a biomarker, and it mints
  // it under `user.id`: the marker joins the record's catalogue, not the
  // caller's, so the owner has a usable catalogue afterwards.
  const { user, grantId } = await requireRecordAuth("write", "labs");

  const parsed = await parseJsonBody(
    request,
    createLabResultSchema(await resolveStoredTimezone(user.timezone)),
    {
      maxBytes: 16 * 1024,
      action: "labs.create.validation-failed",
      countIssues: true,
      errorCode: "labs.create.invalid",
      onInvalid: (error) => auditInvalidCreate(user.id, error.issues),
    },
  );
  if (!parsed.ok) return parsed.error;

  const {
    biomarkerId,
    panel,
    analyte,
    value,
    valueText,
    unit,
    referenceLow,
    referenceHigh,
    sourceReferenceLow,
    sourceReferenceHigh,
    sourceReferenceText,
    takenAt,
    note,
    source,
    encounterId,
  } = parsed.data;

  // v1.18.9 — a qualitative reading carries `valueText` ("negativ" / …) instead
  // of a number. The Zod refine guarantees exactly one of the two is present.
  const isQualitative = valueText !== undefined;

  // Every row links a catalog marker — no `LabResult` ever persists unlinked
  // (v1.18.1 High). Two paths converge on a `biomarker`:
  //  - Structured: a `biomarkerId` is supplied; resolve + verify ownership
  //    (a forged / foreign id is a 404).
  //  - Free-text: no `biomarkerId`; resolve-or-mint the marker by
  //    `(userId, lower(analyte))` so the legacy quick-capture path still
  //    yields a linked, editable, detail-navigable reading.
  let biomarker: ResolvedBiomarker | null = null;
  if (biomarkerId) {
    const found = await findOwnedMarker(user.id, biomarkerId);
    if (!found) {
      return apiError("Biomarker not found", 404, {
        errorCode: "labs.biomarker.notFound",
      });
    }
    biomarker = found;
  } else {
    biomarker = await resolveOrMintBiomarker(user.id, {
      analyte: analyte as string,
      resultKind: readingKind(valueText),
      // A qualitative reading mints with an empty unit but the printed range;
      // a numeric one supplies its unit (Zod requires it on this path).
      unit: isQualitative ? (unit ?? "") : (unit as string),
      referenceLow: referenceLow ?? null,
      referenceHigh: referenceHigh ?? null,
      panel: panel ?? null,
    });
  }

  // The marker's unit is the one every reading is stored under. A reading that
  // states another unit is converted when the marker's analyte is known and the
  // registry has the pair (the value, and the report's own window with it, with
  // what the report printed kept beside it); otherwise it cannot be written:
  // the number would be kept and the label swapped, and nothing downstream
  // could tell. Compared only when a unit was actually sent: with a
  // `biomarkerId` it may be omitted, and then the marker's unit is the stated
  // one. A freshly minted marker already has the reading's own unit.
  let storedValue = value ?? null;
  let storedSourceLow = isQualitative ? null : (sourceReferenceLow ?? null);
  let storedSourceHigh = isQualitative ? null : (sourceReferenceHigh ?? null);
  let convertedFrom: { sourceValue: number; sourceUnit: string } | null = null;
  if (!isQualitative && value !== undefined) {
    const reading = await readingInMarkerUnit(prisma, {
      marker: biomarker,
      value,
      unit,
      sourceReferenceLow: storedSourceLow,
      sourceReferenceHigh: storedSourceHigh,
      mayAdoptUnit: await grantIdAllows(grantId, "manage", "labs"),
    });
    if (!reading.ok) {
      annotate({
        action: { name: "labs.create.unit-mismatch" },
        meta: { biomarkerId: biomarker.id, reason: reading.reason },
      });
      return unitRefusal(reading.reason, unit, biomarker);
    }
    storedValue = reading.value;
    const outOfRange = valueRangeRefusal(biomarker.name, reading.value);
    if (outOfRange) return outOfRange;
    storedSourceLow = reading.sourceReferenceLow;
    storedSourceHigh = reading.sourceReferenceHigh;
    if (reading.converted) {
      convertedFrom = {
        sourceValue: reading.sourceValue,
        sourceUnit: reading.sourceUnit,
      };
      annotate({
        action: { name: "labs.create.unit-converted" },
        meta: { biomarkerId: biomarker.id },
      });
    }
  }

  const storedUnit = await unitToStore(prisma, { valueText, unit }, biomarker);
  // The marker's range says nothing about a number whose unit nobody named.
  const range = unitNotStated(storedUnit, biomarker) ? null : biomarker;
  // Field by field, never a spread of `parsed.data`. The row stamps name, unit
  // and range as they are now; reads resolve the CURRENT ones via `serialise`.
  const created = await prisma.labResult.create({
    data: {
      userId: user.id,
      biomarkerId: biomarker.id,
      panel: biomarker.panel,
      analyte: biomarker.name,
      // Exactly one of value / valueText is set (the Zod XOR refine).
      value: storedValue,
      valueText: valueText ?? null,
      unit: storedUnit,
      // What the report printed, when the value above is a conversion of it.
      sourceValue: convertedFrom?.sourceValue ?? null,
      sourceUnit: convertedFrom?.sourceUnit ?? null,
      referenceLow: range?.lowerBound ?? null,
      referenceHigh: range?.upperBound ?? null,
      // The window this reading's own report printed, kept beside the catalog
      // stamp rather than folded into it: it governs THIS reading's verdict,
      // and the catalog band stays the net for every reading without one. A
      // qualitative reading has no window to record.
      sourceReferenceLow: storedSourceLow,
      sourceReferenceHigh: storedSourceHigh,
      sourceReferenceText: isQualitative ? null : (sourceReferenceText ?? null),
      takenAt,
      // v1.25 (iOS #36) — provenance: the on-device-OCR path posts
      // `source: "OCR"`; an omitted field stays "MANUAL" so the legacy
      // hand-entry contract is unchanged. Narrowed to the closed enum by Zod,
      // never spread from the body.
      source: source ?? "MANUAL",
      noteEncrypted: note ? encryptNoteToBytes(note) : null,
    },
  });
  // The by-the-way half: file the reading against the visit the form offered,
  // if it offered one. Best-effort by design — the reading is the write that
  // matters, and a link that could not be made (a visit deleted between the
  // suggestion and the save) must not lose it. The link service narrows both
  // ends to this record, so an id naming nothing simply writes nothing.
  if (encounterId) {
    await linkTargets(prisma, {
      userId: user.id,
      sourceKind: "encounter",
      sourceId: encounterId,
      targetKind: "labResult",
      targetIds: [created.id],
    }).catch(() => {});
  }

  invalidateUserHealthScore(user.id);
  const dto = serialiseLabResult(created, biomarker);

  await auditLog("labResult.create", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: { labResultId: created.id },
  });

  annotate({
    action: { name: "labs.create" },
    meta: {
      labResultId: created.id,
      biomarkerId: biomarker.id,
      // Whether the client picked a catalog marker (structured) vs the
      // free-text path that resolved-or-minted one server-side.
      structured: biomarkerId !== undefined,
      // v1.25 (iOS #36) — provenance of the reading ("MANUAL" | "OCR").
      source: source ?? "MANUAL",
      // Which window governs this reading's verdict, so a dashboard can see
      // how often a report's own range displaces the catalog band.
      referenceOrigin: dto.referenceOrigin,
    },
  });

  // A lab panel landed: resolve "annual blood panel" reminders now.
  await satisfyAfterEntry(user.id);

  // The labs arm of the data-arrival spine. The day-scoped singleton key is
  // the panel grouping: twelve markers from one draw make one arrival.
  fireAndForget(
    () =>
      emitDataArrival({
        userId: user.id,
        kind: "labs_panel",
        newestSampleAt: created.takenAt,
        insertedCount: 1,
        refId: created.panel ?? undefined,
        source: "manual",
      }),
    { action: "arrival.emit" },
  );

  return apiSuccess(dto, 201);
}

/** The refusal for a reading whose unit differs from its marker's. */
/**
 * The 422 for a reading its marker cannot take. A marker without a unit that
 * holds numbers stored without one gets its own code: no unit can be chosen
 * for those numbers from this reading, so the person sets it first.
 */
function unitRefusal(
  reason: ReadingRefusal,
  readingUnit: string | undefined,
  marker: { name: string; unit: string },
) {
  const meta = { markerUnit: marker.unit, readingUnit, reason };
  if (reason === "marker_unit_unset") {
    return apiError(
      `${marker.name} has values saved without a unit. Set the marker's unit first, then add this reading.`,
      422,
      { errorCode: "labs.unit.unset", ...meta },
    );
  }
  return apiError(
    unitMismatchMessage(readingUnit, marker.name, marker.unit),
    422,
    { errorCode: "labs.unit.mismatch", ...meta },
  );
}

function unitMismatchMessage(
  readingUnit: string | undefined,
  markerName: string,
  markerUnit: string,
): string {
  const readingSide =
    !readingUnit || isDimensionlessUnit(readingUnit)
      ? "The reading has no unit"
      : `The reading is in ${readingUnit}`;
  const markerSide = isDimensionlessUnit(markerUnit)
    ? "tracked without a unit"
    : `tracked in ${markerUnit}`;
  return `${readingSide}, but ${markerName} is ${markerSide}.`;
}

/** Only an account-owned marker can be selected explicitly for a reading. */
function findOwnedMarker(userId: string, biomarkerId: string) {
  return prisma.biomarker.findFirst({
    where: { id: biomarkerId, userId },
    select: {
      id: true,
      name: true,
      unit: true,
      lowerBound: true,
      upperBound: true,
      panel: true,
      analyteKey: true,
      unitChangedAt: true,
    },
  });
}
