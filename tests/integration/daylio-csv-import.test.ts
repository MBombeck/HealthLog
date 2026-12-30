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
 *   - a scale on another range than its metric refuses that row only;
 *   - an old export with more activities than the hand-made tag cap stores
 *     every activity as a tag, never as text;
 *   - a scales export lands one metric per scale, whatever the step's word;
 *   - a file past the import ceiling of custom tags is refused whole;
 *   - each activity is listed with the tag it meets (own, catalogue in any
 *     language, Daylio's default words), the person can point any of them at
 *     another tag, and a mapped activity creates no tag.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { readNote } from "@/lib/crypto/note-cipher";
import { textToStream } from "@/lib/import/csv-stream";
import { importDaylioCsv } from "@/lib/import/daylio-csv";
import {
  MAX_CUSTOM_TAGS_PER_USER,
  MAX_IMPORTED_CUSTOM_TAGS_PER_USER,
} from "@/lib/mood/custom-tag-limits";
import { decryptCustomLabel, encryptCustomLabel } from "@/lib/mood/custom-tags";
import {
  daylioCsvFormSchema,
  daylioCsvQuerySchema,
} from "@/lib/validations/record-import";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));

/** The first day a rollup is asked for fails while this is set. */
const rollup = vi.hoisted(() => ({ failNext: false, days: [] as string[] }));
vi.mock("@/lib/rollups/mood-rollups", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/rollups/mood-rollups")>();
  return {
    ...actual,
    recomputeMoodBucketsForEntry: async (
      ...args: Parameters<typeof actual.recomputeMoodBucketsForEntry>
    ) => {
      if (rollup.failNext) {
        rollup.failNext = false;
        throw new Error("one day failed");
      }
      rollup.days.push(args[1]);
      return actual.recomputeMoodBucketsForEntry(...args);
    },
  };
});

const prisma = getPrismaClient();
const EN_USER = "daylio-en";
const DE_USER = "daylio-de";
const OLD_USER = "daylio-2022";
const NEW_USER = "daylio-scales";
const CAP_USER = "daylio-cap";
const MAP_USER = "daylio-map";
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

/** The query and the form fields, as the route hands them on together. */
function query(over: Record<string, string> = {}) {
  const { moods, tags, ...rest } = over;
  return {
    ...daylioCsvQuerySchema.parse(rest),
    ...daylioCsvFormSchema.parse({ moods, tags }),
  };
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
  for (const id of [EN_USER, DE_USER, OLD_USER, NEW_USER, CAP_USER, MAP_USER]) {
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

  describe("several entries in one minute", () => {
    const row = (mood: string, note: string) =>
      `2025-04-01,April 1,Tuesday,8:00 AM,${mood},,,${note}`;
    const file = (...rows: string[]) =>
      [EN.split("\n")[0], ...rows, ""].join("\n");
    const stored = async (userId: string) =>
      (
        await prisma.moodEntry.findMany({
          where: { userId },
          orderBy: { moodLoggedAt: "asc" },
        })
      ).map((e) => readNote(e.noteEncrypted, null));
    const user = async (id: string) => {
      await prisma.user.create({ data: { id, username: id, timezone: TZ } });
      return id;
    };

    it("a later export with one more adds that one", async () => {
      const id = await user("daylio-minute-newer");
      await run(id, file(row("good", "B"), row("meh", "A")));
      // Daylio lists the newest first, so B and A move down.
      const again = file(row("rad", "C"), row("good", "B"), row("meh", "A"));
      expect(await run(id, again)).toMatchObject({
        inserted: 1,
        duplicates: 2,
      });
      expect(await stored(id)).toEqual(["B", "A", "C"]);
      expect(await run(id, again)).toMatchObject({
        inserted: 0,
        duplicates: 3,
      });
    });

    it("a row refused the first time lands once its mood is placed", async () => {
      const id = await user("daylio-minute-refused");
      const csv = file(row("dozy", "X"), row("good", "Y"));
      expect(await run(id, csv)).toMatchObject({ inserted: 1, failed: 1 });
      const placed = { moods: JSON.stringify({ dozy: 2 }) };
      expect(await run(id, csv, placed)).toMatchObject({
        inserted: 1,
        duplicates: 1,
      });
      expect(await stored(id)).toEqual(["Y", "X"]);
    });

    it("an entry edited in Daylio is still the same entry", async () => {
      const id = await user("daylio-minute-edited");
      await run(id, file(row("good", "before")));
      expect(await run(id, file(row("meh", "after")))).toMatchObject({
        inserted: 0,
        duplicates: 1,
      });
      expect(await stored(id)).toEqual(["before"]);
      // With a new one above it, the new one is the one added.
      const both = file(row("rad", "new"), row("meh", "after"));
      expect(await run(id, both)).toMatchObject({ inserted: 1, duplicates: 1 });
      expect(await stored(id)).toEqual(["before", "new"]);
    });
  });

  it("a day whose average fails leaves the others theirs", async () => {
    rollup.failNext = true;
    rollup.days.length = 0;
    const file = [
      "full_date,date,weekday,time,mood,activities,note_title,note",
      "2024-01-03,January 3,Wednesday,8:00 AM,good,,,",
      "2024-01-02,January 2,Tuesday,8:00 AM,good,,,",
      "2024-01-01,January 1,Monday,8:00 AM,good,,,",
      "",
    ].join("\n");
    const result = await run(NEW_USER, file, {});
    expect(result).toMatchObject({ inserted: 3 });
    expect(rollup.days).toHaveLength(2);
    await prisma.moodEntry.deleteMany({ where: { userId: NEW_USER } });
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

it("numbers twenty thousand entries of one minute in one pass", async () => {
  // Each entry looked for its number from one again: 200 million lookups.
  const file = [
    EN.split("\n")[0],
    ...Array.from(
      { length: 20_000 },
      () => "2023-01-08,January 8,Sunday,13:12,good,,,",
    ),
  ].join("\n");
  const start = performance.now();
  const result = await run(CAP_USER, file, { dryRun: "1" });
  expect(result).toMatchObject({ rows: 20_000, failed: 0 });
  expect(performance.now() - start).toBeLessThan(8_000);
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

/** A pre-scales export: 60 activities over three rows, one of them twice. */
const OLD_ACTIVITIES = Array.from({ length: 60 }, (_, i) => `hobby ${i + 1}`);
const OLD = [
  "full_date,date,weekday,time,mood,activities,note_title,note",
  `2022-05-14,May 14,Saturday,8:12 PM,rad,${OLD_ACTIVITIES.slice(0, 30).join(" | ")},,`,
  `2022-05-13,May 13,Friday,7:40 AM,meh,${OLD_ACTIVITIES.slice(30).join(" | ")} | hobby 1,,Just a note.`,
  "",
].join("\n");

/** A scales export: worded, numbered, number and duration scales. */
const SCALES = [
  "full_date,date,weekday,time,mood,activities,scales,note_title,note",
  "2025-03-02,March 2,Sunday,21:40,rad,friends,Pain: Mild 2/5 | Energy: High (4/5) | Sleep: 7:30,,",
  "2025-03-01,March 1,Saturday,08:00,meh,work,Pain: Strong 4/5 | Weight: 72.5,,",
  "2025-02-28,February 28,Friday,22:00,good,,Pain: 1/5 None,,",
  "2025-02-27,February 27,Thursday,22:00,good,,Pain: Mild 2/5 | Mood: ???,,",
  "",
].join("\n");

describe(
  "Daylio CSV import, both export generations",
  { shuffle: false },
  () => {
    it("an old export stores every activity as a tag, past the hand-made cap", async () => {
      expect(OLD_ACTIVITIES.length).toBeGreaterThan(MAX_CUSTOM_TAGS_PER_USER);
      const result = await run(OLD_USER, OLD);
      expect(result).toMatchObject({ inserted: 2, failed: 0 });
      expect(result.daylio?.tags.created).toHaveLength(60);
      const entries = await prisma.moodEntry.findMany({
        where: { userId: OLD_USER },
        orderBy: { moodLoggedAt: "desc" },
      });
      expect(entries.map((e) => e.tags)).toEqual([null, null]);
      expect(await tagLabels(OLD_USER, entries[0].id)).toHaveLength(30);
      expect(await tagLabels(OLD_USER, entries[1].id)).toHaveLength(31);
      expect(readNote(entries[1].noteEncrypted, null)).toBe("Just a note.");
      expect(await prisma.moodTag.count({ where: { userId: OLD_USER } })).toBe(
        60,
      );
    });

    it("a scales export lands one metric per scale, whatever the step's word", async () => {
      const result = await run(NEW_USER, SCALES);
      expect(result).toMatchObject({ inserted: 3, failed: 1 });
      expect(result.errors).toEqual([
        { line: 5, reason: "invalid_number", field: "scales" },
      ]);
      const metrics = await prisma.customMetric.findMany({
        where: { userId: NEW_USER },
        include: { entries: { orderBy: { measuredAt: "desc" } } },
        orderBy: { name: "asc" },
      });
      expect(
        metrics.map((m) => [m.name, m.unit, m.entries.map((e) => e.value)]),
      ).toEqual([
        ["Energy", "/5", [4]],
        ["Pain", "/5", [2, 4, 1]],
        ["Sleep", "min", [450]],
        ["Weight", "", [72.5]],
      ]);
      const entries = await prisma.moodEntry.findMany({
        where: { userId: NEW_USER },
      });
      expect(entries.every((e) => e.tags === null)).toBe(true);
    });

    it("a check past the ceiling lists the activities, a mapping makes it fit", async () => {
      const held = MAX_IMPORTED_CUSTOM_TAGS_PER_USER - 2;
      await prisma.moodTag.createMany({
        data: Array.from({ length: held }, (_, i) => ({
          categoryId: "mtc_custom",
          key: `custom:cap-${i}`,
          labelKey: `custom:cap-${i}`,
          labelEncrypted: encryptCustomLabel(`held ${i}`),
          kind: "BINARY" as const,
          userId: CAP_USER,
        })),
      });
      // The third row is refused (an unplaced mood) and its activity, a
      // fourth new one, does not count against the ceiling.
      const file = (acts: string) =>
        `full_date,date,weekday,time,mood,activities,note_title,note\n2025-03-01,,,08:00,good,${acts},,\n2025-03-02,,,08:00,good,held 3,,\n2025-03-03,,,08:00,sleepy,new d,,\n`;
      const check = await run(CAP_USER, file("new a | new b | new c"), {
        dryRun: "1",
      });
      expect(check.daylio?.tagCeiling).toEqual({ fresh: 3, room: 2 });
      expect(check.daylio?.activities?.map((a) => a.name)).toEqual([
        "new a",
        "new b",
        "new c",
        "held 3",
      ]);
      await expect(
        run(CAP_USER, file("new a | new b | new c")),
      ).rejects.toMatchObject({ errorCode: "import.daylio.too_many_tags" });
      expect(
        await prisma.moodEntry.count({ where: { userId: CAP_USER } }),
      ).toBe(0);
      expect(await prisma.moodTag.count({ where: { userId: CAP_USER } })).toBe(
        held,
      );

      const mapping = { tags: JSON.stringify({ "new c": "custom:cap-1" }) };
      const mapped = await run(CAP_USER, file("new a | new b | new c"), {
        dryRun: "1",
        ...mapping,
      });
      expect(mapped.daylio?.tagCeiling).toEqual({ fresh: 2, room: 2 });
      const fits = await run(CAP_USER, file("new a | new b | new c"), mapping);
      expect(fits).toMatchObject({ inserted: 2, failed: 1 });
      expect(await prisma.moodTag.count({ where: { userId: CAP_USER } })).toBe(
        MAX_IMPORTED_CUSTOM_TAGS_PER_USER,
      );
    });

    it("two imports at once stay under the ceiling and make no twin tags", async () => {
      const user = "daylio-race";
      await prisma.user.create({
        data: { id: user, username: user, timezone: TZ },
      });
      const held = MAX_IMPORTED_CUSTOM_TAGS_PER_USER - 3;
      await prisma.moodTag.createMany({
        data: Array.from({ length: held }, (_, i) => ({
          categoryId: "mtc_custom",
          key: `custom:race-${i}`,
          labelKey: `custom:race-${i}`,
          labelEncrypted: encryptCustomLabel(`held ${i}`),
          kind: "BINARY" as const,
          userId: user,
        })),
      });
      const one = `full_date,date,weekday,time,mood,activities,note_title,note\n2025-04-01,,,08:00,good,x | y | z,,\n`;
      const two = `full_date,date,weekday,time,mood,activities,note_title,note\n2025-04-02,,,08:00,good,z | y | x,,\n`;
      const results = await Promise.allSettled([
        run(user, one),
        run(user, two),
      ]);
      expect(
        results.map((r) =>
          r.status === "rejected" ? String(r.reason) : r.status,
        ),
      ).toEqual(["fulfilled", "fulfilled"]);
      const own = await prisma.moodTag.findMany({
        where: { userId: user },
        select: { labelEncrypted: true },
      });
      expect(own).toHaveLength(MAX_IMPORTED_CUSTOM_TAGS_PER_USER);
      const labels = own.map((t) => decryptCustomLabel(t.labelEncrypted));
      expect(new Set(labels).size).toBe(labels.length);
    });
  },
);

/** Default Daylio words, a German catalogue word, and a hand-mapped one. */
const MAP = [
  "full_date,date,weekday,time,mood,activities,note_title,note",
  "2025-03-02,,,21:40,good,eat healthy | Smoking | Gym | Board games | gym | Lifting,,",
  "2025-03-01,,,08:00,good,Nikotin | board games | Elsewhere,,",
  "",
].join("\n");

describe(
  "Daylio CSV import, activity to tag mapping",
  { shuffle: false },
  () => {
    beforeAll(async () => {
      await prisma.moodTag.create({
        data: {
          categoryId: "mtc_custom",
          key: "custom:workout",
          labelKey: "custom:workout",
          labelEncrypted: encryptCustomLabel("Workout"),
          kind: "BINARY",
          userId: MAP_USER,
        },
      });
    });

    it("a check lists each activity with the tag it meets, or none", async () => {
      const check = await run(MAP_USER, MAP, { dryRun: "1" });
      expect(check.daylio?.activities).toEqual([
        { name: "eat healthy", rows: 1, tag: "ate_well" },
        { name: "Smoking", rows: 1, tag: "nicotine" },
        { name: "Gym", rows: 1, tag: null },
        { name: "Board games", rows: 2, tag: null },
        { name: "Lifting", rows: 1, tag: null },
        { name: "Nikotin", rows: 1, tag: "nicotine" },
        { name: "Elsewhere", rows: 1, tag: null },
      ]);
      // A mapping shows in the plan; the list keeps the unmapped match.
      const mapped = await run(MAP_USER, MAP, {
        dryRun: "1",
        tags: JSON.stringify({ gym: "custom:workout", Smoking: "alcohol" }),
      });
      expect(mapped.daylio?.activities?.[1]).toEqual({
        name: "Smoking",
        rows: 1,
        tag: "nicotine",
      });
      expect(mapped.daylio?.tags).toEqual({
        matched: ["eat healthy", "Smoking", "Gym", "Nikotin"],
        created: ["Board games", "Lifting", "Elsewhere"],
      });
      expect(await prisma.moodTag.count({ where: { userId: MAP_USER } })).toBe(
        1,
      );
    });

    it("a mapped activity links its tag and creates none", async () => {
      const result = await run(MAP_USER, MAP, {
        tags: JSON.stringify({
          Gym: "custom:workout",
          Lifting: "custom:workout",
          Smoking: "alcohol",
          // Neither a tag the person can see nor one that exists: ignored.
          Elsewhere: "custom:sport",
          "Board games": "no-such-tag",
        }),
      });
      expect(result).toMatchObject({ inserted: 2, failed: 0 });
      const entries = await prisma.moodEntry.findMany({
        where: { userId: MAP_USER },
        orderBy: { moodLoggedAt: "desc" },
      });
      expect(await tagLabels(MAP_USER, entries[0].id)).toEqual([
        "Board games",
        "Workout",
        "alcohol",
        "ate_well",
      ]);
      expect(await tagLabels(MAP_USER, entries[1].id)).toEqual([
        "Board games",
        "Elsewhere",
        "nicotine",
      ]);
      const own = await prisma.moodTag.findMany({
        where: { userId: MAP_USER },
        select: { labelEncrypted: true },
      });
      expect(
        own.map((t) => decryptCustomLabel(t.labelEncrypted)).sort(),
      ).toEqual(["Board games", "Elsewhere", "Workout"]);
    });

    it("the mapping is a JSON object from activity to tag key", async () => {
      const form = daylioCsvFormSchema.parse({
        tags: JSON.stringify({ Gym: "custom:workout" }),
      });
      expect(form.tags).toEqual({ Gym: "custom:workout" });
      expect(() =>
        daylioCsvFormSchema.parse({ tags: JSON.stringify({ Gym: 3 }) }),
      ).toThrow();
    });
  },
);

describe("Daylio CSV import, a zone other than the account's", () => {
  it("files the entry under the day the check showed, in the chosen zone", async () => {
    const userId = "daylio-zone";
    await prisma.user.create({
      data: { id: userId, username: userId, timezone: TZ },
    });
    const csv = [
      "full_date,date,weekday,time,mood,activities,note_title,note",
      "2025-03-01,March 1,Saturday,11:30 PM,good,,,",
      "",
    ].join("\n");
    const q = { timezone: "America/New_York" };
    const check = await run(userId, csv, { ...q, dryRun: "1" });
    expect(check.preview.map((p) => p.date)).toEqual(["2025-03-01"]);
    await run(userId, csv, q);
    const entry = await prisma.moodEntry.findFirstOrThrow({
      where: { userId },
      select: { date: true, tz: true, moodLoggedAt: true },
    });
    expect(entry).toEqual({
      date: "2025-03-01",
      tz: "America/New_York",
      moodLoggedAt: new Date("2025-03-02T04:30:00Z"),
    });
  });
});
