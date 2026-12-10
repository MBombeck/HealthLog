/**
 * The Daylio CSV import against a real Postgres (#1694), with an English
 * and a German export:
 *
 *   - a check writes nothing (no entry, no tag, no metric) and lists every
 *     mood name with its place, the tags and metrics it would create;
 *   - the import stores one DAYLIO entry per row: the mood on 1-5, the
 *     activities as tag links (catalogue in either language, the person's own
 *     tag, else a new custom tag), the scales as custom metric values, the
 *     title and body as the encrypted note;
 *   - a renamed mood is refused until it is placed, then lands;
 *   - the same file again writes nothing, and an entry deleted in HealthLog
 *     since stays deleted;
 *   - a scale on another range than its metric refuses that row only.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { readNote } from "@/lib/crypto/note-cipher";
import { textToStream } from "@/lib/import/csv-stream";
import { importDaylioCsv } from "@/lib/import/daylio-csv";
import { decryptCustomLabel, encryptCustomLabel } from "@/lib/mood/custom-tags";
import { daylioCsvQuerySchema } from "@/lib/validations/record-import";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));

const prisma = getPrismaClient();
const EN_USER = "daylio-en";
const DE_USER = "daylio-de";
const TZ = "Europe/Berlin";
const NOW = new Date("2026-12-01T12:00:00Z");

const EN = [
  "full_date,date,weekday,time,mood,activities,note_title,note",
  '2025-03-02,March 2,Sunday,9:15 PM,rad,friends | Board games | pain 2/10,Great day,"Long walk, then ""games""."',
  "2025-03-01,March 1,Saturday,8:00 AM,meh,work | pain 6/10,,",
  "2025-03-01,March 1,Saturday,8:00 AM,good,,,",
  "2025-02-28,February 28,Friday,10:30 PM,sleepy,,,",
  "2025-02-27,February 27,Thursday,7:00 PM,awful,pain 4/5,,",
  "2027-01-01,January 1,Friday,7:00 PM,good,,,",
  "",
].join("\n");

const DE = [
  "full_date,date,weekday,time,mood,activities,note_title,note,scales",
  "01.03.2025,1. März,Samstag,21:40,super,Freunde | gelesen | Sport,,Schöner Abend,Schmerz 3/10",
  "28.02.2025,28. Feb.,Freitag,07:05,schlecht,Sport,,,Schmerz 7/10",
  "",
].join("\n");

function query(over: Record<string, string> = {}) {
  return daylioCsvQuerySchema.parse(over);
}

async function run(
  userId: string,
  csv: string,
  q: Record<string, string> = {},
) {
  return importDaylioCsv({
    userId,
    tz: TZ,
    stream: textToStream(csv, 32),
    maxBytes: 1_000_000,
    query: query(q),
    now: NOW,
  });
}

beforeAll(async () => {
  await truncateAllTables(prisma);
  for (const id of [EN_USER, DE_USER]) {
    await prisma.user.create({ data: { id, username: id, timezone: TZ } });
  }
  // The German account already tracks "Sport" as its own tag.
  await prisma.moodTag.create({
    data: {
      categoryId: "mtc_custom",
      key: "custom:sport",
      labelKey: "custom:sport",
      labelEncrypted: encryptCustomLabel("Sport"),
      kind: "BINARY",
      userId: DE_USER,
    },
  });
  // And a pain metric on a scale of ten, deleted since.
  await prisma.customMetric.create({
    data: {
      userId: DE_USER,
      name: "Schmerz",
      unit: "/10",
      deletedAt: new Date("2025-01-01T00:00:00Z"),
    },
  });
});

async function tagLabels(userId: string, entryId: string) {
  const links = await prisma.moodEntryTagLink.findMany({
    where: { moodEntryId: entryId },
    select: {
      moodTag: { select: { key: true, userId: true, labelEncrypted: true } },
    },
  });
  return links
    .map((l) =>
      l.moodTag.userId === userId
        ? decryptCustomLabel(l.moodTag.labelEncrypted)
        : l.moodTag.key,
    )
    .sort();
}

describe("Daylio CSV import, English export", { shuffle: false }, () => {
  it("a check writes nothing and lists the plan", async () => {
    const result = await run(EN_USER, EN, { dryRun: "1" });
    expect(result).toMatchObject({
      kind: "daylio",
      rows: 6,
      inserted: 3,
      failed: 3,
      duplicates: 0,
    });
    expect(result.errors).toEqual([
      { line: 5, reason: "unknown_mood", field: "mood" },
      { line: 6, reason: "unit_mismatch", field: "scales" },
      { line: 7, reason: "future_date", field: "date" },
    ]);
    expect(result.daylio?.moods).toEqual([
      { name: "rad", rows: 1, score: 5 },
      { name: "meh", rows: 1, score: 3 },
      { name: "good", rows: 1, score: 4 },
      { name: "sleepy", rows: 1, score: null },
      { name: "awful", rows: 1, score: 1 },
    ]);
    expect(result.daylio?.tags).toEqual({
      matched: ["friends"],
      created: ["Board games", "work"],
      overLimit: [],
    });
    expect(result.daylio?.metrics).toEqual({ matched: [], created: ["pain"] });
    expect(await prisma.moodEntry.count({ where: { userId: EN_USER } })).toBe(
      0,
    );
    expect(await prisma.moodTag.count({ where: { userId: EN_USER } })).toBe(0);
    expect(
      await prisma.customMetric.count({ where: { userId: EN_USER } }),
    ).toBe(0);
  });

  it("the import stores entries, tags, metric values and notes", async () => {
    const result = await run(EN_USER, EN, {
      moods: JSON.stringify({ sleepy: 2 }),
    });
    expect(result).toMatchObject({ rows: 6, inserted: 4, failed: 2 });
    const entries = await prisma.moodEntry.findMany({
      where: { userId: EN_USER },
      orderBy: [{ moodLoggedAt: "desc" }, { externalId: "asc" }],
    });
    expect(
      entries.map((e) => [e.externalId, e.mood, e.score, e.source, e.date]),
    ).toEqual([
      ["daylio:2025-03-02T21:15", "SUPER_GUT", 5, "DAYLIO", "2025-03-02"],
      ["daylio:2025-03-01T08:00#2", "GUT", 4, "DAYLIO", "2025-03-01"],
      ["daylio:2025-03-01T08:00", "OKAY", 3, "DAYLIO", "2025-03-01"],
      ["daylio:2025-02-28T22:30", "SCHLECHT", 2, "DAYLIO", "2025-02-28"],
    ]);
    // 21:15 in Berlin in March is 20:15 UTC.
    expect(entries[0].moodLoggedAt.toISOString()).toBe(
      "2025-03-02T20:15:00.000Z",
    );
    expect(readNote(entries[0].noteEncrypted, null)).toBe(
      'Great day\n\nLong walk, then "games".',
    );
    expect(entries[0].note).toBeNull();
    expect(await tagLabels(EN_USER, entries[0].id)).toEqual([
      "Board games",
      "friends",
    ]);
    expect(await tagLabels(EN_USER, entries[2].id)).toEqual(["work"]);
    // Two rows in one minute are two entries, the second a second later.
    expect(
      entries[1].moodLoggedAt.getTime() - entries[2].moodLoggedAt.getTime(),
    ).toBe(1000);

    const pain = await prisma.customMetric.findFirstOrThrow({
      where: { userId: EN_USER, name: "pain" },
      include: { entries: { orderBy: { value: "asc" } } },
    });
    expect(pain.unit).toBe("/10");
    expect(pain.entries.map((e) => [e.value, e.unit])).toEqual([
      [2, "/10"],
      [6, "/10"],
    ]);
  });

  it("the same file again writes nothing, and a deletion holds", async () => {
    const before = await prisma.moodEntry.findFirstOrThrow({
      where: { userId: EN_USER, externalId: "daylio:2025-02-28T22:30" },
    });
    await prisma.moodEntry.update({
      where: { id: before.id },
      data: { deletedAt: new Date() },
    });
    const result = await run(EN_USER, EN, {
      moods: JSON.stringify({ sleepy: 2 }),
    });
    expect(result).toMatchObject({ inserted: 0, duplicates: 4, failed: 2 });
    expect(await prisma.moodEntry.count({ where: { userId: EN_USER } })).toBe(
      4,
    );
    expect(
      (await prisma.moodEntry.findUniqueOrThrow({ where: { id: before.id } }))
        .deletedAt,
    ).not.toBeNull();
    expect(
      await prisma.customMetricEntry.count({ where: { userId: EN_USER } }),
    ).toBe(2);
    expect(await prisma.moodTag.count({ where: { userId: EN_USER } })).toBe(2);
  });
});

describe("Daylio CSV import, German export", { shuffle: false }, () => {
  it("reads day-first dates, a scales column and the person's own words", async () => {
    const check = await run(DE_USER, DE, { dryRun: "1", dateOrder: "dmy" });
    expect(check).toMatchObject({ rows: 2, inserted: 2, failed: 0 });
    expect(check.daylio?.moods).toEqual([
      { name: "super", rows: 1, score: 5 },
      { name: "schlecht", rows: 1, score: 2 },
    ]);
    expect(check.daylio?.tags).toEqual({
      matched: ["Freunde", "gelesen", "Sport"],
      created: [],
      overLimit: [],
    });
    expect(check.daylio?.metrics).toEqual({
      matched: ["Schmerz"],
      created: [],
    });

    const result = await run(DE_USER, DE, { dateOrder: "dmy" });
    expect(result).toMatchObject({ inserted: 2, failed: 0 });
    const entries = await prisma.moodEntry.findMany({
      where: { userId: DE_USER },
      orderBy: { moodLoggedAt: "desc" },
    });
    expect(entries.map((e) => [e.externalId, e.mood])).toEqual([
      ["daylio:2025-03-01T21:40", "SUPER_GUT"],
      ["daylio:2025-02-28T07:05", "SCHLECHT"],
    ]);
    expect(readNote(entries[0].noteEncrypted, null)).toBe("Schöner Abend");
    expect(await tagLabels(DE_USER, entries[0].id)).toEqual([
      "Sport",
      "friends",
      "reading",
    ]);
    // The deleted metric of the same name and range came back.
    const metric = await prisma.customMetric.findFirstOrThrow({
      where: { userId: DE_USER, name: "Schmerz" },
      include: { entries: { orderBy: { value: "asc" } } },
    });
    expect(metric.deletedAt).toBeNull();
    expect(metric.entries.map((e) => e.value)).toEqual([3, 7]);
    expect(await prisma.moodTag.count({ where: { userId: DE_USER } })).toBe(1);
  });

  it("refuses a file that is not a Daylio export as a whole", async () => {
    await expect(
      run(DE_USER, "type,value,unit\nWEIGHT,80,kg\n"),
    ).rejects.toMatchObject({ errorCode: "import.daylio.not_daylio" });
  });
});
