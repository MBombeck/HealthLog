import { describe, expect, it } from "vitest";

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
  type,
  value,
  source: "MANUAL",
  measuredAt: "2026-12-20T05:40:00.000Z",
  timeZone: TZ,
  ...over,
});

const read = (
  draft: Parameters<typeof readPapNight>[0]["draft"],
  stored: StoredPapReading[] = [],
  over: Partial<Parameters<typeof readPapNight>[0]> = {},
) =>
  readPapNight({
    draft,
    night: storedPapNight(stored, DATE, TZ),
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
    expect(storedPapNight([late], "2026-12-20", TZ).PAP_USAGE).toBe(late);
    expect(storedPapNight([late], "2026-12-21", TZ)).toEqual({});
  });

  it("shows the typed value before one of another source, else the latest", () => {
    const typed = row("PAP_AHI", 2);
    const sent = row("PAP_AHI", 3, {
      source: "EXTERNAL",
      measuredAt: "2026-12-20T06:40:00.000Z",
    });
    const file = row("PAP_AHI", 4, { source: "IMPORT" });
    expect(storedPapNight([sent, typed], DATE, TZ).PAP_AHI).toBe(typed);
    expect(storedPapNight([file, sent], DATE, TZ).PAP_AHI).toBe(sent);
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
    });
  });

  it("leaves out an empty, an untouched and a cleared field", () => {
    const stored = [row("PAP_USAGE", 432), row("PAP_AHI", 1.8)];
    expect(
      read({ PAP_USAGE: "7:12", PAP_AHI: " ", PAP_LEAK: "" }, stored),
    ).toEqual({ rows: [], problems: {} });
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
    const night = storedPapNight(
      [
        row("PAP_USAGE", 400, {
          measuredAt: "2026-12-21T00:30:00.000Z",
          timeZone: "America/New_York",
        }),
      ],
      DATE,
      TZ,
    );
    expect(read({ PAP_LEAK: "12" }, [], { night }).rows[0]?.measuredAt).toBe(
      NOW.toISOString(),
    );
    // The figure itself keeps its instant, so it replaces that same night.
    expect(read({ PAP_USAGE: "6" }, [], { night }).rows[0]?.measuredAt).toBe(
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
    ).toBe("2026-12-09T18:15:00.000Z");
  });

  it("names every field that does not read", () => {
    const { problems } = read({ PAP_USAGE: "abc", PAP_AHI: "999" });
    expect(problems).toEqual({ PAP_USAGE: "duration", PAP_AHI: "range" });
  });
});
