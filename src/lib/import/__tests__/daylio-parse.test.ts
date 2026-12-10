/**
 * Reading Daylio's export (#1694): columns by name, 24- and 12-hour times,
 * activities and scales, the note, and the entry identity.
 */
import { describe, expect, it } from "vitest";

import { toCSV } from "@/lib/csv";
import { formatMoodEntriesForExport } from "@/lib/export";
import {
  daylioColumns,
  daylioExternalId,
  daylioNote,
  daylioTime,
  parseScale,
  splitDaylioItems,
} from "../daylio-parse";

describe("daylio-parse", () => {
  it("finds the columns by name, whatever their order", () => {
    expect(
      daylioColumns([
        "﻿full_date",
        "date",
        "weekday",
        "time",
        "mood",
        "activities",
        "note_title",
        "note",
      ]),
    ).toEqual({
      full_date: 0,
      time: 3,
      mood: 4,
      activities: 5,
      note_title: 6,
      note: 7,
    });
    expect(daylioColumns(["Mood", "Full_Date", "scales"])).toEqual({
      mood: 0,
      full_date: 1,
      scales: 2,
    });
  });

  it("refuses a header without the date or the mood", () => {
    expect(daylioColumns(["type", "value", "unit"])).toBeNull();
    expect(daylioColumns(["full_date", "time", "activities"])).toBeNull();
  });

  it("reads 24-hour and 12-hour times", () => {
    expect(daylioTime("13:12")).toBe("13:12");
    expect(daylioTime("9:05")).toBe("09:05");
    expect(daylioTime("1:12 PM")).toBe("13:12");
    expect(daylioTime("12:30 am")).toBe("00:30");
    expect(daylioTime("12:30 p.m.")).toBe("12:30");
    expect(daylioTime("21.40")).toBe("21:40");
    expect(daylioTime("25:00")).toBeNull();
    expect(daylioTime("13:12 PM")).toBeNull();
    expect(daylioTime("evening")).toBeNull();
  });

  it("reads a scale and refuses what is not one", () => {
    expect(parseScale("pain 8/10")).toEqual({
      name: "pain",
      value: 8,
      max: 10,
    });
    expect(parseScale("Schmerz: 3 / 5")).toEqual({
      name: "Schmerz",
      value: 3,
      max: 5,
    });
    expect(parseScale("Sleep 8 hours")).toBeNull();
    expect(parseScale("movies / tv")).toBeNull();
    expect(parseScale("pain 11/10")).toBeNull();
  });

  it("splits activities from scales, in either column", () => {
    expect(
      splitDaylioItems(
        "Sleep 8 hours | Read book | pain 3/10 | read book",
        "energy 4/5, stress 7,5/10",
      ),
    ).toEqual({
      activities: ["Sleep 8 hours", "Read book"],
      scales: [
        { name: "pain", value: 3, max: 10 },
        { name: "energy", value: 4, max: 5 },
        { name: "stress", value: 7.5, max: 10 },
      ],
    });
    expect(splitDaylioItems("", "")).toEqual({ activities: [], scales: [] });
  });

  it("joins title and body into one note", () => {
    expect(daylioNote("Long day", "Walked<br>home\r\nlate")).toBe(
      "Long day\n\nWalked\nhome\nlate",
    );
    expect(daylioNote("", "  ")).toBeNull();
  });

  it("identifies an entry by date and minute, then by order", () => {
    expect(daylioExternalId("2025-03-01", "21:40", 1)).toBe(
      "daylio:2025-03-01T21:40",
    );
    expect(daylioExternalId("2025-03-01", "21:40", 2)).toBe(
      "daylio:2025-03-01T21:40#2",
    );
  });

  it("re-exports an imported note that starts like a formula as text", () => {
    const csv = toCSV(
      formatMoodEntriesForExport([
        {
          date: "2025-03-01",
          mood: "GUT",
          score: 4,
          tags: null,
          note: '=HYPERLINK("http://x","y")',
          source: "DAYLIO",
          moodLoggedAt: new Date("2025-03-01T20:40:00Z"),
        },
      ]),
    );
    expect(csv).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
  });
});
