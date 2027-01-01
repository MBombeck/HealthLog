/**
 * v1.18.9 — POST /api/labs/ocr/commit
 *
 * Writes ONLY the rows the human confirmed on the review screen. Each row
 * resolves-or-mints a user-scoped biomarker by `(userId, lower(analyte))` —
 * exactly like the manual lab-write path — then creates a `LabResult` with
 * `source: "OCR"`. A row that now duplicates a live reading (re-checked at
 * commit time) is skipped rather than written. Idempotent (Idempotency-Key).
 *
 * `userId` is always narrowed from the session — never a body field. The write
 * `data` object is built field-by-field (no mass assignment).
 *
 * The response carries the resolved `outcome` alongside the two lists. The
 * dialog used to raise a green toast on any 200, so a re-scan in which every
 * confirmed row turned out to be a duplicate reported "saved 0 readings" under
 * a tick. The verdict is the server's to compute; the dialog only renders it.
 */
import { textEquals } from "@/lib/db-like";
import { foldForMatch } from "@/lib/i18n/fold-for-match";
import { NextRequest } from "next/server";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiSuccess, getClientIp, sanitiseZodIssues } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import { prisma } from "@/lib/db";
import { invalidateUserHealthScore } from "@/lib/cache/invalidate";
import { withIdempotency } from "@/lib/idempotency";
import { satisfyAfterEntry } from "@/lib/measurement-reminders/satisfy-due";
import { emitDataArrival } from "@/lib/arrivals/emit-shared";
import {
  namesOfSeveralMarkers,
  rememberImportAlias,
} from "@/lib/labs/biomarker-aliases";
import {
  addAliasToIndex,
  loadMarkerIndex,
  resolveInIndex,
  type IndexedMarker,
  type MarkerIndex,
} from "@/lib/labs/biomarker-resolve";
import {
  resolveOrMintBiomarker,
  type MintedBiomarker,
} from "@/lib/labs/biomarker-store";
import { BiomarkerNameTakenError } from "@/lib/labs/biomarker-name-taken";
import { readingInMarkerUnit } from "@/lib/labs/reading-conversion";
import { unitNotStated } from "@/lib/labs/dimensionless";
import { sameLabUnit } from "@/lib/labs/unit-normalise";
import { parseReferenceRange } from "@/lib/labs/parse-reference-range";
import { serialiseLabResult } from "@/lib/labs/serialise";
import { unitToStore } from "@/lib/labs/unit-moved";
import {
  linkOcrLabsToVaultDocument,
  type InsertedLabForLink,
} from "@/lib/labs/vault-link";
import { linkTargets } from "@/lib/links";
import { annotate } from "@/lib/logging/context";
import { classifyWrittenOutcome } from "@/lib/outcome/written-outcome";
import {
  ocrCommitSchema,
  type OcrCommitRow,
  type OcrSkippedRowDto,
} from "@/lib/validations/labs-ocr";
import {
  labReadingDay,
  labReadingDaySearchRange,
} from "@/lib/labs/reading-day";
import { resolveStoredTimezone, resolveUserTimezone } from "@/lib/tz/resolver";
import { readingKind } from "@/lib/labs/marker-name-match";

export const POST = apiHandler(withIdempotency<[NextRequest]>(commitOcrRows));

/**
 * True when a live reading already records this analyte+day+value. The day
 * is the reading's calendar day (`labReadingDay`), not its UTC day: a
 * hand-entered morning draw east of UTC sits on the previous UTC day, and the
 * UTC window let the scan of the same report write it again.
 */
async function isDuplicate(
  userId: string,
  row: OcrCommitRow,
  tz: string,
  /** The marker the row resolves to, when it resolves to one already. */
  biomarkerId: string | null,
  /** Whether the person picked that marker, whatever the name says. */
  picked: boolean,
): Promise<boolean> {
  const day = labReadingDay(new Date(row.takenAt), tz);
  const rows = await prisma.labResult.findMany({
    where: {
      userId,
      deletedAt: null,
      // The printed name, or a reading already filed under the marker this
      // name resolves to: an earlier report may have spelled it another way.
      OR: [
        { analyte: textEquals(row.analyte.trim()) },
        ...(biomarkerId ? [{ biomarkerId }] : []),
      ],
      takenAt: labReadingDaySearchRange(day),
    },
    select: {
      value: true,
      valueText: true,
      unit: true,
      sourceValue: true,
      sourceUnit: true,
      takenAt: true,
      biomarkerId: true,
      biomarker: { select: { unit: true } },
    },
    take: 100,
  });
  // A picked marker overrules the name: the blood's "pH" of that day is not
  // the urine's, even when both read 7.
  const candidates = rows.filter(
    (c) =>
      labReadingDay(c.takenAt, tz) === day &&
      (!picked || c.biomarkerId === null || c.biomarkerId === biomarkerId),
  );
  for (const c of candidates) {
    // The same figure, but nobody knows in what unit: not the same reading.
    if (row.unit?.trim() && unitNotStated(c.unit, c.biomarker)) continue;
    if (row.value !== undefined && c.value !== null && c.value === row.value) {
      return true;
    }
    // A reading stored converted holds the value in the marker's unit, so the
    // same scan committed again no longer equals it. What the report printed is
    // kept beside it: the same number in the same unit is the same reading.
    if (
      row.value !== undefined &&
      row.unit !== undefined &&
      c.sourceValue !== null &&
      c.sourceValue === row.value &&
      c.sourceUnit !== null &&
      sameLabUnit(c.sourceUnit, row.unit)
    ) {
      return true;
    }
    if (
      row.valueText !== undefined &&
      c.valueText !== null &&
      c.valueText.trim().toLowerCase() === row.valueText.trim().toLowerCase()
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Stable in-batch dedup key for a confirmed row: analyte (lower+trim) + the
 * reading's calendar day + the value dimension that `isDuplicate` matches on. Two rows in ONE document
 * that resolve to the same key are the same reading; only the first is written.
 * Mirrors the `isDuplicate` match semantics so in-batch dedup no longer depends
 * on a prior row autocommitting before the next row's live query runs.
 */
function inBatchKey(
  row: OcrCommitRow,
  tz: string,
  biomarkerId: string | null,
): string {
  // Two spellings of one marker in one document are one marker.
  const analyte = biomarkerId
    ? `bm:${biomarkerId}`
    : row.analyte.trim().toLowerCase();
  const dayKey = labReadingDay(new Date(row.takenAt), tz);
  const valuePart =
    row.value !== undefined
      ? `n:${row.value}`
      : row.valueText !== undefined
        ? `t:${row.valueText.trim().toLowerCase()}`
        : "∅";
  return `${analyte}|${dayKey}|${valuePart}`;
}

/** The name as the report prints it, whatever the person typed over it. */
function printedNameOf(row: OcrCommitRow): string {
  return row.printedName ?? row.analyte;
}

/** The marker the row's name resolves to, or null for one not there yet. */
function resolvedMarker(
  index: MarkerIndex,
  row: OcrCommitRow,
): IndexedMarker | null {
  return (
    resolveInIndex(index, row.analyte, row.unit ?? null, {
      resultKind: readingKind(row.valueText),
    })?.marker ?? null
  );
}

/**
 * Whether the person named the marker, so the next report spelled this way
 * matches on its own: they picked it, or typed its name over a printed one
 * nothing answered to. Typing over a name that has a marker corrects a misread
 * and says nothing about that name.
 */
function namedByPerson(index: MarkerIndex, row: OcrCommitRow): boolean {
  if (row.biomarkerId) return true;
  return (
    row.printedName !== undefined &&
    resolvedMarker(index, { ...row, analyte: row.printedName }) === null
  );
}

/** The printed names this commit files under more than one marker, folded. */
function sharedNames(
  index: MarkerIndex,
  rows: readonly OcrCommitRow[],
): ReadonlySet<string> {
  return namesOfSeveralMarkers(
    rows.map((row) => ({
      printed: printedNameOf(row),
      marker:
        row.biomarkerId ??
        resolvedMarker(index, row)?.id ??
        `new:${foldForMatch(row.analyte)}`,
    })),
  );
}

async function commitOcrRows(request: NextRequest) {
  const { user } = await requireAuth();

  // OCR_MAX_ROWS rows at every field's longest bound run past 256 KB; 512
  // keeps a full report in one body with room to spare.
  const parsed = await parseJsonBody(
    request,
    ocrCommitSchema(await resolveStoredTimezone(user.timezone)),
    {
      maxBytes: 512 * 1024,
      action: "labs.ocr.commit.validation-failed",
      countIssues: true,
      onInvalid: (error) => {
        // Free-text analyte / unit could land in a Zod issue message — strip values.
        const auditIssues = sanitiseZodIssues(error.issues, {
          stripValuesFromMessage: true,
        });
        fireAndForget(
          () =>
            auditLog("labs.ocr.commit.validation-failed", {
              userId: user.id,
              details: { issues: auditIssues },
            }),
          { action: "audit.log.write" },
        );
      },
    },
  );
  if (!parsed.ok) return parsed.error;

  const inserted: ReturnType<typeof serialiseLabResult>[] = [];
  const skipped: OcrSkippedRowDto[] = [];
  // The rows actually written: a re-commit of duplicates links nothing new.
  const linkable: InsertedLabForLink[] = [];
  // Keys written in THIS request, so an in-document duplicate is caught before
  // the prior row is visible. A mid-row failure can leave an orphan biomarker,
  // benign and self-healing, as on the manual lab-write path.
  const writtenInBatch = new Set<string>();

  const tz = await resolveUserTimezone(user.id);
  // The account's markers and aliases, loaded once: every row resolves its
  // name against them the way the review did, and finds one minted before it.
  const markerIndex = await loadMarkerIndex(prisma, user.id);
  const several = sharedNames(markerIndex, parsed.data.rows);
  let aliasesRemembered = 0;
  for (const row of parsed.data.rows) {
    const isQualitative = row.valueText !== undefined;

    // The marker the person picked on the review screen, if they picked one.
    let chosen: IndexedMarker | null = null;
    if (row.biomarkerId) {
      chosen =
        markerIndex.markers.find((m) => m.id === row.biomarkerId) ?? null;
      if (!chosen) {
        skipped.push({
          analyte: row.analyte.trim(),
          reason: "unknown_biomarker",
        });
        continue;
      }
    }
    const existing = chosen ?? resolvedMarker(markerIndex, row);
    const resolvedId = existing?.id ?? null;
    const printedName = printedNameOf(row);
    if (
      existing &&
      namedByPerson(markerIndex, row) &&
      row.rememberAlias !== false &&
      !several.has(foldForMatch(printedName)) &&
      (await rememberImportAlias(prisma, user.id, existing, printedName))
    ) {
      addAliasToIndex(markerIndex, existing.id, printedName);
      aliasesRemembered += 1;
    }

    const key = inBatchKey(row, tz, resolvedId);
    if (
      writtenInBatch.has(key) ||
      (await isDuplicate(user.id, row, tz, resolvedId, chosen !== null))
    ) {
      skipped.push({ analyte: row.analyte.trim(), reason: "duplicate" });
      continue;
    }

    // The window read off the report: the confirmed bounds (maybe corrected on
    // review) win over a re-parse of the string, which rides along anyway.
    const printed = parseReferenceRange(row.referenceText, row.unit);
    const sourceLow = row.referenceLow ?? printed?.low ?? null;
    const sourceHigh = row.referenceHigh ?? printed?.high ?? null;
    const sourceText = printed?.text ?? null;
    const biomarker =
      chosen ??
      (await resolveOcrMarker(
        user.id,
        row,
        markerIndex,
        sourceLow,
        sourceHigh,
      ));
    if (biomarker === null) {
      skipped.push({ analyte: row.analyte.trim(), reason: "name_taken" });
      continue;
    }

    // The marker's unit is the one the reading is stored under. A row that
    // states another unit is converted when the marker's analyte is known and
    // the registry has the pair, with what the report printed kept beside it;
    // otherwise it cannot be written: the number would be kept under a unit it
    // is not in. The review screen marks such a row before Save; this is the
    // backstop for a client that did not, and for a marker whose unit changed
    // between the scan and the commit. A freshly minted marker adopted this
    // row's unit, so it cannot disagree.
    let storedValue = row.value ?? null;
    let storedSourceLow = isQualitative ? null : sourceLow;
    let storedSourceHigh = isQualitative ? null : sourceHigh;
    let convertedFrom: { sourceValue: number; sourceUnit: string } | null =
      null;
    if (!isQualitative && row.value !== undefined) {
      const reading = await readingInMarkerUnit(prisma, {
        marker: biomarker,
        value: row.value,
        unit: row.unit,
        sourceReferenceLow: storedSourceLow,
        sourceReferenceHigh: storedSourceHigh,
      });
      if (!reading.ok) {
        skipped.push({ analyte: row.analyte.trim(), reason: "unit_mismatch" });
        continue;
      }
      storedValue = reading.value;
      storedSourceLow = reading.sourceReferenceLow;
      storedSourceHigh = reading.sourceReferenceHigh;
      if (reading.converted) {
        convertedFrom = {
          sourceValue: reading.sourceValue,
          sourceUnit: reading.sourceUnit,
        };
      }
    }

    // Field-by-field — never spread the parsed row. The row stamps the resolved
    // catalog name/unit/range as historical truth and keeps the FK.
    const created = await prisma.labResult.create({
      data: {
        userId: user.id,
        biomarkerId: biomarker.id,
        panel: biomarker.panel,
        analyte: biomarker.name,
        value: storedValue,
        valueText: row.valueText ?? null,
        unit: await unitToStore(prisma, row, biomarker),
        sourceValue: convertedFrom?.sourceValue ?? null,
        sourceUnit: convertedFrom?.sourceUnit ?? null,
        referenceLow: biomarker.lowerBound,
        referenceHigh: biomarker.upperBound,
        sourceReferenceLow: storedSourceLow,
        sourceReferenceHigh: storedSourceHigh,
        sourceReferenceText: isQualitative ? null : sourceText,
        takenAt: row.takenAt,
        source: "OCR",
        noteEncrypted: null,
      },
    });

    writtenInBatch.add(key);
    // A freshly minted marker is now the row's; key the batch on it too.
    writtenInBatch.add(inBatchKey(row, tz, biomarker.id));
    inserted.push(serialiseLabResult(created, biomarker));
    linkable.push({
      labResultId: created.id,
      analyte: created.analyte,
      value: created.value,
      valueText: created.valueText,
      unit: created.unit,
      referenceLow: created.referenceLow,
      referenceHigh: created.referenceHigh,
      takenAt: created.takenAt,
    });
  }
  if (inserted.length > 0) invalidateUserHealthScore(user.id);

  // Cross-link the freshly inserted labs to the vault document the client
  // filed the scanned bytes into. Best-effort: the labs are the authoritative
  // write, so a link failure (module off, foreign / missing document) never
  // fails the commit. Owner + module checks live inside the linker.
  if (parsed.data.documentId && linkable.length > 0) {
    await linkOcrLabsToVaultDocument(
      user.id,
      parsed.data.documentId,
      linkable,
    ).catch(() => {});
    // v1.43 — the stored relation as well: each written result points at the
    // report it was read from (`lab_result_document_links`), so the result's
    // and the document's `related` lists name each other. Best-effort for the
    // same reason; the service narrows both ends to this record.
    await linkTargets(prisma, {
      userId: user.id,
      sourceKind: "document",
      sourceId: parsed.data.documentId,
      targetKind: "labResult",
      targetIds: linkable.map((row) => row.labResultId),
    }).catch(() => {});
  }

  // The visit the review step offered, if any: one link per result row, since a
  // marker re-run on another day belongs to its own visit (hence m:n). Best
  // effort like the vault cross-link; the service narrows both ends to this
  // record, so an id naming nothing writes nothing.
  if (parsed.data.encounterId && linkable.length > 0) {
    await linkTargets(prisma, {
      userId: user.id,
      sourceKind: "encounter",
      sourceId: parsed.data.encounterId,
      targetKind: "labResult",
      targetIds: linkable.map((row) => row.labResultId),
    }).catch(() => {});
  }

  await auditLog("labs.ocr.commit", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: {
      count: inserted.length,
      skipped: skipped.length,
      aliasesRemembered,
    },
  });

  annotate({
    action: { name: "labs.ocr.committed" },
    meta: {
      inserted: inserted.length,
      skipped: skipped.length,
      linkedVisit: parsed.data.encounterId ? 1 : 0,
    },
  });

  // A lab panel just landed: resolve "annual blood panel" reminders now.
  if (inserted.length > 0) {
    await satisfyAfterEntry(user.id);

    // The labs arm of the data-arrival spine. This seam knows its whole
    // panel (`linkable`), so it emits once with the newest draw date and the
    // true inserted count.
    const newestTakenAt = linkable.reduce<Date | null>(
      (acc, r) => (!acc || r.takenAt > acc ? r.takenAt : acc),
      null,
    );
    if (newestTakenAt) {
      fireAndForget(
        () =>
          emitDataArrival({
            userId: user.id,
            kind: "labs_panel",
            newestSampleAt: newestTakenAt,
            insertedCount: inserted.length,
            source: "ocr",
          }),
        { action: "arrival.emit" },
      );
    }
  }

  return apiSuccess({
    inserted,
    skipped,
    outcome: classifyWrittenOutcome({
      written: inserted.length,
      skipped: skipped.length,
    }),
  });
}

/** Resolve a confirmed row with the same result context used during review. */
function resolveOcrMarker(
  userId: string,
  row: OcrCommitRow,
  index: MarkerIndex,
  referenceLow: number | null,
  referenceHigh: number | null,
): Promise<MintedBiomarker | null> {
  return resolveOrMintBiomarker(
    userId,
    {
      analyte: row.analyte,
      resultKind: readingKind(row.valueText),
      // Text can omit its unit; numeric rows have one after validation.
      unit: row.unit ?? "",
      referenceLow,
      referenceHigh,
      panel: row.panel ?? null,
    },
    { index },
  ).catch((error: unknown) => {
    if (error instanceof BiomarkerNameTakenError) return null;
    throw error;
  });
}
