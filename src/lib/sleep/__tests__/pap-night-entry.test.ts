import { describe, expect, it, vi } from "vitest";

import { userDayKey } from "@/lib/tz/format";
import { instantFromField } from "@/lib/tz/instant-field";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { PAP_SOURCE_ORDER } from "../pap-night-resolve";
import { PapNights } from "../pap-night-store";
import {
  papSeedText,
  readPapField,
  readPapNight,
  storedPapNight,
  type StoredPapReading,
} from "../pap-night-entry";

const TZ = "Europe/Berlin";
const NOW = new Date("2026-12-20T07:15:30.000Z");
const DATE = "2026-12-20";

const row = (
  type: string,
  value: number,
  over: Partial<StoredPapReading> = {},
): StoredPapReading => ({
  id: `${type}-${over.source ?? "MANUAL"}`,
  type,
  value,
  source: "MANUAL",
  measuredAt: "2026-12-20T05:40:00.000Z",
  timeZone: TZ,
  ...over,
});

const near = (rows: StoredPapReading[]) => ({
  rows,
  sourceOrder: PAP_SOURCE_ORDER,
});

const read = (
  draft: Parameters<typeof readPapNight>[0]["draft"],
  stored: StoredPapReading[] = [],
  over: Partial<Parameters<typeof readPapNight>[0]> = {},
) =>
  readPapNight({
    draft,
    stored: near(stored),
    date: DATE,
    timeZone: TZ,
    locale: "de",
    now: NOW,
    ...over,
  });

describe("the night a form opens with", () => {
  it("is named by the wake day in the zone the row was filed in", () => {
    const late = row("PAP_USAGE", 400, {
      // The 20th in New York, already the 21st in Berlin.
      measuredAt: "2026-12-21T00:30:00.000Z",
      timeZone: "America/New_York",
    });
    expect(storedPapNight(near([late]), "2026-12-20", TZ).PAP_USAGE).toBe(late);
    expect(storedPapNight(near([late]), "2026-12-21", TZ)).toEqual({});
  });

  it("shows the typed value before one of another source, else the source order", () => {
    const typed = row("PAP_AHI", 2);
    const sent = row("PAP_AHI", 3, {
      source: "EXTERNAL",
      measuredAt: "2026-12-20T06:40:00.000Z",
    });
    const file = row("PAP_AHI", 4, { source: "IMPORT" });
    expect(storedPapNight(near([sent, typed]), DATE, TZ).PAP_AHI).toBe(typed);
    expect(storedPapNight(near([file, sent]), DATE, TZ).PAP_AHI).toBe(sent);
  });
});

describe("a field", () => {
  it("opens with text that reads back as the stored value", () => {
    for (const minutes of [0, 5, 432, 437, 1440]) {
      const text = papSeedText("PAP_USAGE", minutes, "de");
      expect(readPapField("PAP_USAGE", text, "de")).toEqual({ value: minutes });
    }
    expect(papSeedText("PAP_USAGE", 437, "de")).toBe("7:17");
    expect(papSeedText("PAP_AHI", 1.8, "de")).toBe("1,8");
    expect(papSeedText("PAP_AHI", undefined, "de")).toBe("");
  });

  it("takes a comma and a point in every language", () => {
    for (const locale of ["de", "en"] as const) {
      expect(readPapField("PAP_LEAK", "10,7", locale)).toEqual({ value: 10.7 });
      expect(readPapField("PAP_LEAK", "10.7", locale)).toEqual({ value: 10.7 });
      expect(readPapField("PAP_USAGE", "7,2", locale)).toEqual({ value: 432 });
      expect(readPapField("PAP_USAGE", "7.2", locale)).toEqual({ value: 432 });
    }
  });

  it("says what is wrong with an entry", () => {
    expect(readPapField("PAP_USAGE", "viel", "de")).toEqual({
      problem: "duration",
    });
    expect(readPapField("PAP_USAGE", "25", "de")).toEqual({
      problem: "tooLong",
    });
    expect(readPapField("PAP_AHI", "x", "de")).toEqual({ problem: "number" });
    expect(readPapField("PAP_AHI", "201", "de")).toEqual({ problem: "range" });
    expect(readPapField("PAP_AHI", "-1", "de")).toEqual({ problem: "range" });
    expect(readPapField("PAP_PRESSURE", "0", "de")).toEqual({
      problem: "range",
    });
  });
});

describe("what a save sends", () => {
  it("is every typed figure at one instant, a zero included", () => {
    const at = NOW.toISOString();
    expect(
      read({
        PAP_USAGE: "0",
        PAP_AHI: "0",
        PAP_LEAK: "0",
        PAP_PRESSURE: "9,8",
      }),
    ).toEqual({
      rows: [
        { type: "PAP_USAGE", value: 0, measuredAt: at },
        { type: "PAP_AHI", value: 0, measuredAt: at },
        { type: "PAP_LEAK", value: 0, measuredAt: at },
        { type: "PAP_PRESSURE", value: 9.8, measuredAt: at },
      ],
      problems: {},
      meets: null,
    });
  });

  it("leaves out an empty, an untouched and a cleared field", () => {
    const stored = [row("PAP_USAGE", 432), row("PAP_AHI", 1.8)];
    expect(
      read({ PAP_USAGE: "7:12", PAP_AHI: " ", PAP_LEAK: "" }, stored),
    ).toEqual({ rows: [], problems: {}, meets: null });
    // The same value in another notation is no change either.
    expect(read({ PAP_USAGE: "7,2" }, stored).rows).toEqual([]);
  });

  it("keeps the instant of the night that is there, and joins the others to it", () => {
    const stored = [row("PAP_USAGE", 432, { source: "EXTERNAL" })];
    expect(
      read({ PAP_USAGE: "7:30", PAP_LEAK: "12" }, stored).rows.map(
        (r) => r.measuredAt,
      ),
    ).toEqual(["2026-12-20T05:40:00.000Z", "2026-12-20T05:40:00.000Z"]);
  });

  it("does not join a figure to an instant that is another day here", () => {
    const filed = [
      row("PAP_USAGE", 400, {
        measuredAt: "2026-12-21T00:30:00.000Z",
        timeZone: "America/New_York",
      }),
    ];
    expect(read({ PAP_LEAK: "12" }, filed).rows[0]?.measuredAt).toBe(
      NOW.toISOString(),
    );
    // The figure itself keeps its instant, so it replaces that same night.
    expect(read({ PAP_USAGE: "6" }, filed).rows[0]?.measuredAt).toBe(
      "2026-12-21T00:30:00.000Z",
    );
  });

  it("puts an earlier night on its own day in the profile's zone", () => {
    // 07:15 on the 20th in Auckland's evening; the server's day is the 19th.
    const now = new Date("2026-12-19T18:15:00.000Z");
    const zone = { timeZone: "Pacific/Auckland", now, locale: "en" as const };
    expect(read({ PAP_AHI: "2" }, [], zone).rows[0]?.measuredAt).toBe(
      now.toISOString(),
    );
    expect(
      read({ PAP_AHI: "2" }, [], { ...zone, date: "2026-12-10" }).rows[0]
        ?.measuredAt,
    ).toBe("2026-12-09T23:00:00.000Z");
  });

  it("names every field that does not read", () => {
    const { problems } = read({ PAP_USAGE: "abc", PAP_AHI: "999" });
    expect(problems).toEqual({ PAP_USAGE: "duration", PAP_AHI: "range" });
  });
});

/**
 * The rows a save sends, given to the server's own `PapNights`: after a move
 * the stored nights keep the zone they were filed in, and the figure has to
 * reach the picked date without touching a night beside it.
 */
describe("a save after a change of time zone", () => {
  const ZONES = [
    "Europe/Berlin",
    "Europe/London",
    "America/New_York",
    "America/Los_Angeles",
    "Asia/Tokyo",
    "Pacific/Auckland",
    "Pacific/Kiritimati",
  ];
  const HOUR = 3_600_000;
  const START = Date.parse("2026-12-31T00:00:00.000Z");

  for (const source of ["MANUAL", "EXTERNAL"]) {
    it(`leaves the nights beside it alone (${source})`, async () => {
      const wrong: string[] = [];
      let sent = 0;
      let moved = 0;
      let refused = 0;
      for (const from of ZONES)
        for (const to of ZONES) {
          for (let hour = 0; hour < 24; hour += 2) {
            const now = new Date(START + hour * HOUR);
            const today = userDayKey(now, to);
            // Nights in the old zone, each ended at seven there.
            const all = [27, 28, 29, 30, 31].map((day) => ({
              ...row("PAP_USAGE", 400 + day, { source, timeZone: from }),
              id: `night-${day}`,
              externalId: `pap-night:2026-12-${day}`,
              measuredAt: instantFromField(`2026-12-${day}T07:00`, from)!,
            }));
            for (const back of [0, 1, 2]) {
              const date = userDayKey(new Date(+now - back * 24 * HOUR), to);
              if (date > today) continue;
              // The picked night is the gap between the others.
              for (const rows of [
                all.filter((r) => r.externalId !== `pap-night:${date}`),
                all,
              ]) {
                const past = rows.filter(
                  (r) => Date.parse(r.measuredAt) <= +now,
                );
                const own = past.find(
                  (r) => r.externalId === `pap-night:${date}`,
                );
                const result = read({ PAP_USAGE: "5:00" }, past, {
                  date,
                  timeZone: to,
                  now,
                });
                if (result.meets) {
                  // Only while the clock is still on a night filed there.
                  refused++;
                  if (back > 0 || result.meets === date) {
                    wrong.push(`refused ${from} to ${to}, ${date}`);
                  }
                  continue;
                }
                const at = new Date(result.rows[0]!.measuredAt);
                const reading = {
                  type: "PAP_USAGE",
                  source: "MANUAL",
                  measuredAt: at,
                };
                const nights = await PapNights.load(
                  serverHolding(past),
                  "user",
                  to,
                  [reading],
                );
                const night = nights.resolve(reading);
                sent++;
                if (+at !== +now) moved++;
                const expected = source === "MANUAL" ? own?.id : undefined;
                if (
                  night.stored?.id !== expected ||
                  night.externalId !== `pap-night:${date}`
                ) {
                  wrong.push(`${from} to ${to}, ${now.toISOString()}, ${date}`);
                }
              }
            }
          }
        }
      expect(wrong).toEqual([]);
      expect(sent).toBeGreaterThan(1_000);
      expect(moved).toBeGreaterThan(500);
      expect(refused).toBeLessThan(sent / 10);
    });
  }

  it("meets no deleted neighbour on a past date, which it cannot see", async () => {
    const wrong: string[] = [];
    for (const from of ZONES)
      for (const to of ZONES) {
        const noon = (zone: string) =>
          Date.parse(instantFromField("2026-12-29T12:00", zone)!);
        if (Math.abs(noon(from) - noon(to)) >= 12 * HOUR) continue;
        const deleted = [28, 30].map((day) => ({
          ...row("PAP_USAGE", 400, { timeZone: from }),
          externalId: `pap-night:2026-12-${day}`,
          measuredAt: instantFromField(`2026-12-${day}T07:00`, from)!,
        }));
        for (let hour = 0; hour < 24; hour++) {
          const now = new Date(START + hour * HOUR);
          const { rows } = read({ PAP_USAGE: "5:00" }, [], {
            date: "2026-12-29",
            timeZone: to,
            now,
          });
          const reading = {
            type: "PAP_USAGE",
            source: "MANUAL",
            measuredAt: new Date(rows[0]!.measuredAt),
          };
          const nights = await PapNights.load(
            serverHolding(deleted, now),
            "user",
            to,
            [reading],
          );
          if (nights.resolve(reading).externalId !== "pap-night:2026-12-29") {
            wrong.push(`${from} to ${to}, ${now.toISOString()}`);
          }
        }
      }
    expect(wrong).toEqual([]);
  });

  /** The one read `PapNights.load` makes. */
  function serverHolding(
    rows: StoredPapReading[],
    deletedAt: Date | null = null,
  ) {
    const stored = rows.map((r) => ({
      ...r,
      measuredAt: new Date(r.measuredAt),
      deletedAt,
      recordingMethod: null,
    }));
    return {
      measurement: { findMany: async () => stored },
    } as unknown as Parameters<typeof PapNights.load>[0];
  }
});
