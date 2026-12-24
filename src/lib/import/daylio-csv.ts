/**
 * Import of a Daylio CSV export (#1694).
 *
 * Each row becomes one mood entry (source `DAYLIO`): the mood name sits on
 * the 1-5 scale (Daylio's default names and HealthLog's own are known, any
 * other name is assigned on the preview), every activity becomes a mood tag
 * (never text): the tag the person picked for it on the preview, else
 * the one of the same name, else a new one; each scale becomes a value of one custom metric per scale
 * name (`Pain: Mild 2/5` → `Pain`, 2 on `/5`), and the note title and body
 * become the entry's note. A file whose activities would take the person
 * past the import ceiling of custom tags is refused before anything is
 * written.
 *
 * The entry's identity is its Daylio date and minute (`daylio-parse.ts`),
 * stored as the entry's external id. A re-upload of the same export, or of a
 * later export that repeats older entries, skips every entry already in the
 * record, including one deleted here since: it stays deleted. The entry, its
 * tag links and its scale values land in one transaction.
 */
import {
  invalidateUserCorrelationPatterns,
  invalidateUserMood,
} from "@/lib/cache/invalidate";
import { encryptNote } from "@/lib/crypto/note-cipher";
import { prisma } from "@/lib/db";
import { readCsvRecords, type CsvRecord } from "@/lib/import/csv-stream";
import { parseCsvDate } from "@/lib/import/csv-values";
import {
  RecordImportRefusal,
  RecordImportReport,
} from "@/lib/import/record-import-report";
import { withUnit } from "@/lib/format/unit-join";
import { importZone } from "@/lib/import/import-zone";
import { annotate } from "@/lib/logging/context";
import { moodDateKey } from "@/lib/mood/date-key";
import { levelAForWrite } from "@/lib/mood/level-a";
import { createTagLinks } from "@/lib/mood/tag-links";
import { recomputeMoodBucketsForEntry } from "@/lib/rollups/mood-rollups";
import { getScoreForMood } from "@/lib/validations/mood";
import type {
  DaylioCsvQuery,
  RecordImportResult,
  RecordImportRowReason,
} from "@/lib/validations/record-import";

import {
  daylioColumns,
  daylioExternalId,
  daylioNote,
  daylioTime,
  scaleUnit,
  splitDaylioItems,
  type DaylioColumns,
} from "./daylio-parse";
import {
  DaylioMetricBook,
  DaylioMoodBook,
  DaylioTagBook,
} from "./daylio-vocabulary";

export const DAYLIO_CSV_MAX_ROWS = 20_000;
/** The mood note's cap (`createMoodEntrySchema`). */
const NOTE_MAX = 500;

/** One row, read and checked, before anything about it is written. */
export interface DaylioRow {
  line: number;
  externalId: string;
  instant: Date;
  dateKey: string;
  time: string;
  mood: string;
  note: string | null;
  activities: string[];
  scales: ReturnType<typeof splitDaylioItems>["scales"];
}

const cellOf =
  (record: Pick<CsvRecord, "fields">, columns: DaylioColumns) =>
  (c: keyof DaylioColumns) => {
    const i = columns[c];
    return i === undefined ? "" : (record.fields[i] ?? "").trim();
  };

type RowResult =
  | { ok: true; row: DaylioRow }
  | { ok: false; reason: RecordImportRowReason; field: string };

/** One record → a row, or the first reason it cannot be one. */
export function readDaylioRow(
  record: Pick<CsvRecord, "line" | "fields">,
  columns: DaylioColumns,
  opts: {
    dateOrder: DaylioCsvQuery["dateOrder"];
    timezone: string;
    now: Date;
    moods: DaylioMoodBook;
    occurrence: (base: string) => number;
  },
): RowResult {
  const cell = cellOf(record, columns);
  const fail = (reason: RecordImportRowReason, field: string): RowResult => ({
    ok: false,
    reason,
    field,
  });

  const rawTime = cell("time");
  const time = rawTime === "" ? "12:00" : daylioTime(rawTime);
  if (time === null) return fail("invalid_time", "time");
  const date = parseCsvDate(cell("full_date"), time, {
    order: opts.dateOrder,
    timezone: opts.timezone,
  });
  if (!date.ok) return fail(date.reason, "date");
  if (date.instant.getTime() > opts.now.getTime()) {
    return fail("future_date", "date");
  }

  const moodName = cell("mood");
  if (!moodName) return fail("missing_value", "mood");
  const mood = opts.moods.level(moodName);
  if (mood === null) return fail("unknown_mood", "mood");

  const note = daylioNote(cell("note_title"), cell("note"));
  if (note !== null && note.length > NOTE_MAX) {
    return fail("text_too_long", "note");
  }

  const { activities, scales, unreadScales } = splitDaylioItems(
    cell("activities"),
    cell("scales"),
  );
  if (unreadScales.length > 0) return fail("invalid_number", "scales");
  const nth = opts.occurrence(daylioExternalId(date.dateKey, time, 1));
  return {
    ok: true,
    row: {
      line: record.line,
      externalId: daylioExternalId(date.dateKey, time, nth),
      // A second entry in the same minute is stored a second later: an entry
      // is unique by its instant, and Daylio's export stops at the minute.
      instant: new Date(date.instant.getTime() + (nth - 1) * 1000),
      dateKey: date.dateKey,
      time,
      mood,
      note,
      activities,
      scales,
    },
  };
}

async function writeRow(args: {
  userId: string;
  /** The import's zone: the one the row's time was read in. */
  zone: string;
  row: DaylioRow;
  tagKeys: string[];
  values: Array<{ id: string; unit: string; value: number }>;
}): Promise<string> {
  const { userId, zone, row } = args;
  const date = moodDateKey(row.instant, zone);
  await prisma.$transaction(async (tx) => {
    const entry = await tx.moodEntry.create({
      data: {
        userId,
        date,
        tz: zone,
        mood: row.mood,
        score: getScoreForMood(row.mood),
        ...levelAForWrite(row.mood),
        tags: null,
        note: null,
        noteEncrypted: encryptNote(row.note),
        source: "DAYLIO",
        externalId: row.externalId,
        moodLoggedAt: row.instant,
      },
      select: { id: true },
    });
    if (args.tagKeys.length > 0) {
      await createTagLinks(entry.id, userId, args.tagKeys, tx);
    }
    if (args.values.length > 0) {
      await tx.customMetricEntry.createMany({
        data: args.values.map((v) => ({
          userId,
          customMetricId: v.id,
          value: v.value,
          unit: v.unit,
          measuredAt: row.instant,
        })),
      });
    }
  });
  return date;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code: unknown }).code === "P2002"
  );
}

export async function importDaylioCsv(args: {
  userId: string;
  tz: string;
  stream: ReadableStream<Uint8Array>;
  maxBytes: number;
  query: DaylioCsvQuery;
  now?: Date;
  onWritten?: (rows: number) => void;
}): Promise<RecordImportResult> {
  const { userId, query } = args;
  const dryRun = query.dryRun;
  const zone = importZone(query.timezone, args.tz);
  const report = new RecordImportReport("daylio", dryRun);
  const now = args.now ?? new Date();
  const moods = new DaylioMoodBook(query.moods);
  const [tags, metrics, existing] = await Promise.all([
    DaylioTagBook.load(userId, dryRun, query.tags),
    DaylioMetricBook.load(userId, dryRun),
    prisma.moodEntry.findMany({
      where: { userId, source: "DAYLIO", externalId: { not: null } },
      select: { externalId: true },
    }),
  ]);
  const held = new Set(existing.map((e) => e.externalId));
  const seen = new Map<string, number>();
  const occurrence = (base: string) => {
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n;
  };
  const touched = new Set<string>();
  let columns: DaylioColumns | null = null;

  // The whole file is read before the first write (it is bounded by
  // `maxBytes`): whether its activities fit the tag ceiling is known only
  // once every row is read, and a file that does not fit writes nothing.
  const records: CsvRecord[] = [];
  for await (const record of readCsvRecords(args.stream, {
    maxBytes: args.maxBytes,
  })) {
    if (columns === null) {
      columns = daylioColumns(record.fields);
      if (columns === null)
        throw new RecordImportRefusal("import.daylio.not_daylio");
      continue;
    }
    records.push(record);
  }
  if (columns === null) throw new RecordImportRefusal("import.daylio.empty");
  const header = columns;
  const read = records.map(
    (record, i): RowResult | "row_limit" | "oversized_row" =>
      i >= DAYLIO_CSV_MAX_ROWS
        ? "row_limit"
        : record.oversized
          ? "oversized_row"
          : readDaylioRow(record, header, {
              dateOrder: query.dateOrder,
              timezone: zone,
              now,
              moods,
              occurrence,
            }),
  );
  // Only the rows this import would write count against the tag ceiling.
  tags.survey(
    read.flatMap((r) =>
      typeof r === "object" && r.ok && !held.has(r.row.externalId)
        ? [r.row.activities]
        : [],
    ),
  );
  if (!dryRun) tags.assertRoom();

  try {
    for (const [i, record] of records.entries()) {
      report.rows += 1;
      const result = read[i]!;
      if (typeof result === "string") {
        report.fail(record.line, result);
        continue;
      }
      if (!result.ok) {
        report.fail(record.line, result.reason, result.field);
        continue;
      }
      const row = result.row;
      if (held.has(row.externalId)) {
        report.duplicate(row.line);
        continue;
      }
      const values: Array<{ id: string; unit: string; value: number }> = [];
      let mismatch = false;
      for (const scale of row.scales) {
        const metric = await metrics.resolve(scale);
        if (metric === null) mismatch = true;
        else values.push({ ...metric, value: scale.value });
      }
      if (mismatch) {
        report.fail(row.line, "unit_mismatch", "scales");
        continue;
      }
      const tagKeys = await tags.resolve(row.activities);
      held.add(row.externalId);
      if (dryRun) {
        report.valid += 1;
        report.inserted += 1;
        report.addPreview({
          line: row.line,
          date: row.dateKey,
          time: row.time,
          mood: getScoreForMood(row.mood),
          activities: row.activities.join(" | "),
          scales: row.scales
            .map((s) =>
              s.kind === "rating"
                ? `${s.name} ${s.value}${scaleUnit(s)}`
                : [s.name, withUnit(s.value, scaleUnit(s))].join(" "),
            )
            .join(", "),
        });
        continue;
      }
      try {
        touched.add(
          await writeRow({
            userId,
            zone,
            row,
            tagKeys,
            values,
          }),
        );
      } catch (err) {
        // Another entry holds this minute already (one typed by hand at the
        // same instant, or a second import racing this one).
        if (!isUniqueViolation(err)) throw err;
        report.duplicate(row.line);
        continue;
      }
      report.valid += 1;
      report.inserted += 1;
      args.onWritten?.(1);
    }
  } finally {
    if (touched.size > 0) {
      invalidateUserMood(userId);
      invalidateUserCorrelationPatterns(userId);
      let daysFailed = 0;
      let lastError = "";
      for (const label of touched) {
        try {
          await recomputeMoodBucketsForEntry(userId, label);
        } catch (err) {
          // One day that fails leaves the others their averages.
          daysFailed += 1;
          lastError = err instanceof Error ? err.message : String(err);
        }
      }
      if (daysFailed > 0) {
        annotate({
          meta: {
            mood_rollup_write_failed: true,
            mood_rollup_days_failed: daysFailed,
            mood_rollup_write_error: lastError,
          },
        });
      }
    }
  }
  return report.toResult({
    daylio: {
      moods: moods.report(),
      activities: tags.report(),
      tagCeiling: tags.ceiling(),
      tags: { matched: tags.matched, created: tags.created },
      metrics: { matched: metrics.matched, created: metrics.created },
    },
  });
}
