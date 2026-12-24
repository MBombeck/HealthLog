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
  scaleUnit,
  splitDaylioItems,
} from "../daylio-parse";

/**
 * Synthetic exports of the two generations. 2022: no `scales` column, and an
 * activity may carry a colon or a slash in its name. Since scales: a `scales`
 * column after `activities`, ` | `-separated, worded steps beside the number.
 */
const DAYLIO_2022 = [
  "full_date,date,weekday,time,mood,activities,note_title,note",
  '2022-05-14,May 14,Saturday,8:12 PM,rad,friends | movies & tv | good meal | Spaziergang: Stadtpark | Work 9/5 shift,,"Barbecue, then a film."',
  "2022-05-13,May 13,Friday,7:40 AM,meh,work | headache | Work,,",
].join("\n");
const DAYLIO_2022_ROWS = [
  {
    activities:
      "friends | movies & tv | good meal | Spaziergang: Stadtpark | Work 9/5 shift",
  },
  { activities: "work | headache | Work" },
];

const DAYLIO_2025 = [
  "full_date,date,weekday,time,mood,activities,scales,note_title,note",
  "2025-03-02,March 2,Sunday,21:40,rad,friends | reading,Pain: Mild 2/5 | Energy: High (4/5) | Sleep: 7:30,,",
  "2025-03-01,March 1,Saturday,08:00,meh,work,Pain: Strong 4/5 | Weight: 72.5,,",
  "2025-02-28,February 28,Friday,22:00,good,,Pain: 1/5 None,,",
].join("\n");
const DAYLIO_2025_ROWS = [
  {
    activities: "friends | reading",
    scales: "Pain: Mild 2/5 | Energy: High (4/5) | Sleep: 7:30",
  },
  { activities: "work", scales: "Pain: Strong 4/5 | Weight: 72.5" },
  { activities: "", scales: "Pain: 1/5 None" },
];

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
      kind: "rating",
      max: 10,
    });
    expect(parseScale("Schmerz: 3 / 5")).toEqual({
      name: "Schmerz",
      value: 3,
      kind: "rating",
      max: 5,
    });
    expect(parseScale("Sleep 8 hours")).toBeNull();
    expect(parseScale("movies / tv")).toBeNull();
    expect(parseScale("pain 11/10")).toBeNull();
    expect(parseScale("Pain: whatever")).toBeNull();
  });

  it("reads a worded step as its number, never as part of the name", () => {
    const steps = [
      "Pain: Mild 1/5",
      "Pain: Moderate 2/5",
      "Pain: Strong (4/5)",
      "Pain: 5/5 Unbearable",
    ].map(parseScale);
    expect(steps.map((s) => s?.name)).toEqual(["Pain", "Pain", "Pain", "Pain"]);
    expect(steps.map((s) => s?.value)).toEqual([1, 2, 4, 5]);
    expect(steps.every((s) => s?.kind === "rating" && s.max === 5)).toBe(true);
  });

  it("reads a number scale and a duration scale", () => {
    expect(parseScale("Weight: 72,5")).toEqual({
      name: "Weight",
      value: 72.5,
      kind: "number",
      max: null,
    });
    expect(parseScale("Sleep: 7:30")).toEqual({
      name: "Sleep",
      value: 450,
      kind: "duration",
      max: null,
    });
    expect(scaleUnit({ kind: "rating", max: 5 })).toBe("/5");
    expect(scaleUnit({ kind: "duration", max: null })).toBe("min");
    expect(scaleUnit({ kind: "number", max: null })).toBe("");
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
        { name: "pain", value: 3, kind: "rating", max: 10 },
        { name: "energy", value: 4, kind: "rating", max: 5 },
        { name: "stress", value: 7.5, kind: "rating", max: 10 },
      ],
      unreadScales: [],
    });
    expect(splitDaylioItems("", "")).toEqual({
      activities: [],
      scales: [],
      unreadScales: [],
    });
  });

  it("reads a pre-scales export (2022): every activity is an activity", () => {
    const header = DAYLIO_2022.split("\n")[0].split(",");
    const columns = daylioColumns(header);
    expect(columns?.scales).toBeUndefined();
    const all = DAYLIO_2022_ROWS.map((cells) =>
      splitDaylioItems(cells.activities, ""),
    );
    expect(all.flatMap((r) => r.scales)).toEqual([]);
    expect(all[0].activities).toEqual([
      "friends",
      "movies & tv",
      "good meal",
      "Spaziergang: Stadtpark",
      "Work 9/5 shift",
    ]);
    // The same activity from two groups is one tag.
    expect(all[1].activities).toEqual(["work", "headache"]);
  });

  it("reads a scales export: one scale per name, worded or not", () => {
    const header = DAYLIO_2025.split("\n")[0].split(",");
    expect(daylioColumns(header)).toMatchObject({ activities: 5, scales: 6 });
    const all = DAYLIO_2025_ROWS.map((cells) =>
      splitDaylioItems(cells.activities, cells.scales),
    );
    expect(all.flatMap((r) => r.unreadScales)).toEqual([]);
    const names = new Set(all.flatMap((r) => r.scales.map((s) => s.name)));
    expect([...names].sort()).toEqual(["Energy", "Pain", "Sleep", "Weight"]);
    expect(
      all.map((r) => r.scales.find((s) => s.name === "Pain")?.value),
    ).toEqual([2, 4, 1]);
    // Scale text never becomes an activity.
    expect(all.flatMap((r) => r.activities)).not.toContainEqual(
      expect.stringMatching(/\d\/\d|:/u),
    );
  });

  it("keeps an unreadable scales item apart from the activities", () => {
    expect(splitDaylioItems("work", "Pain: Mild 2/5 | Mood: ???")).toEqual({
      activities: ["work"],
      scales: [{ name: "Pain", value: 2, kind: "rating", max: 5 }],
      unreadScales: ["Mood: ???"],
    });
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
