/**
 * One slot, one amount in words: the reminder and the web say it alike, in
 * every language, with the right plural and halves.
 */
import { describe, expect, it } from "vitest";

import { locales, type Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { getPhaseMessage } from "@/lib/jobs/reminder-phases";
import { COUNT_UNITS } from "@/lib/medications/dose-units";
import { reminderSlotDose } from "@/lib/medications/rolling-takes";
import type { SlotDoseScheduleRow } from "@/lib/medications/scheduling/slot-dose";
import {
  countInText,
  slotDoseText,
  type SlotDose,
} from "@/lib/medications/slot-dose-text";

const NONE: SlotDose = {
  dose: null,
  units: null,
  unit: null,
  differs: true,
  ambiguous: false,
};
const count = (units: number, unit = "tablets"): SlotDose => ({
  ...NONE,
  units,
  unit,
});
const plain = (text: string) => text.replaceAll("\u00a0", " ");
const say = (slot: SlotDose | null, locale: Locale) =>
  plain(slotDoseText(slot, getServerTranslator(locale).t, locale));

function plan(
  id: string,
  over: Partial<SlotDoseScheduleRow> = {},
): SlotDoseScheduleRow {
  return {
    id,
    windowStart: "08:00",
    windowEnd: "08:00",
    daysOfWeek: null,
    timesOfDay: ["08:00"],
    reminderGraceMinutes: null,
    rrule: "FREQ=DAILY",
    rollingIntervalDays: null,
    dose: null,
    unitsPerDose: null,
    ...over,
  };
}

/** The reminder of Tuesday's 08:00 dose, owed by the last of `schedules`. */
async function reminded(
  dose: string,
  schedules: SlotDoseScheduleRow[],
  lastTake = "2026-01-12T07:00:00Z",
): Promise<string> {
  const slotDose = await reminderSlotDose(
    {
      medicationIntakeEvent: {
        findMany: async () => [
          {
            medicationId: "m",
            scheduledFor: new Date(lastTake),
            takenAt: new Date(lastTake),
            skipped: false,
          },
        ],
      },
    } as unknown as Parameters<typeof reminderSlotDose>[0],
    {
      user: { id: "u" },
      id: "m",
      dose,
      unitsPerDose: 1,
      // The plans start with the last take, which answers them all.
      startsOn: new Date(`${lastTake.slice(0, 10)}T00:00:00Z`),
      endsOn: null,
      endedAt: null,
      oneShot: false,
      createdAt: new Date("2025-01-01T00:00:00Z"),
      schedules,
    },
    "Europe/Berlin",
    {
      slotInstant: new Date("2026-01-13T07:00:00Z"),
      scheduleId: schedules.at(-1)!.id,
    },
  );
  const text = plain(
    getPhaseMessage("GREEN", "X", slotDose, "@", 30, "en").message,
  );
  // The web says exactly these words for the same slot.
  expect(text).toContain(`(${say(slotDose, "en")},`);
  return text;
}

describe("the amount in words", () => {
  it("takes the grammar of the count", () => {
    expect(say(count(1), "de")).toBe("1 Tablette");
    expect(say(count(2), "de")).toBe("2 Tabletten");
    expect(say(count(0.5), "de")).toBe("½ Tablette");
    expect(say(count(1.5), "en")).toBe("1½ tablets");
    expect(say(count(2), "ru")).toBe("2 таблетки");
    expect(say(count(5), "ru")).toBe("5 таблеток");
    expect(say(count(5), "pl")).toBe("5 tabletek");
    expect(say(count(0.5), "pl")).toBe("½ tabletki");
  });

  it.each(locales)("has every unit and both hints in %s", (locale) => {
    for (const unit of COUNT_UNITS) {
      for (const n of [0.5, 1, 2, 5]) {
        expect(say(count(n, unit), locale)).not.toMatch(/slotDose|[{}]/);
      }
    }
    for (const slot of [NONE, { ...NONE, ambiguous: true }]) {
      expect(say(slot, locale)).not.toMatch(/^$|slotDose/);
    }
  });

  it("says nothing where nothing is known", () => {
    expect(say(null, "en")).toBe("");
  });
});

describe("the reminder names the plan's amount", () => {
  it("of the weekday the dose is on", async () => {
    const text = await reminded("1 tablets", [
      plan("mo", { rrule: "FREQ=WEEKLY;BYDAY=MO", dose: "1 tablets" }),
      plan("tu", { rrule: "FREQ=WEEKLY;BYDAY=TU", dose: "0.5 tablets" }),
    ]);
    expect(text).toContain("(½ tablet,");
  });

  it("two tablets for a plan that takes two", async () => {
    expect(
      await reminded("1 tablets", [plan("a", { unitsPerDose: 2 })]),
    ).toContain("(2 tablets,");
  });

  it("the medication's text where all plans take the same count", async () => {
    expect(await reminded("10 mg", [plan("a", { unitsPerDose: 2 })])).toContain(
      "(10 mg,",
    );
    expect(await reminded("2 tablets", [plan("a")])).toContain("(2 tablets,");
  });

  it("the plan, not a strength, where one plan takes another count", async () => {
    const evening = plan("a", { dose: "5 mg", timesOfDay: ["20:00"] });
    expect(
      await reminded("5 mg", [evening, plan("b", { unitsPerDose: 2 })]),
    ).toContain("(different amount than usual, see the plan,");
  });

  it("the plan where its own text and units disagree", async () => {
    expect(
      await reminded("5 mg", [
        plan("a", { dose: "1 tablets", unitsPerDose: 2 }),
      ]),
    ).toContain("(different amount than usual, see the plan,");
  });

  it("no sum and no pick where two plans disagree", async () => {
    const text = await reminded("1 tablets", [
      plan("a", { dose: "2 tablets" }),
      plan("b", { dose: "3 tablets" }),
    ]);
    expect(text).toContain("(amount unclear, see the plan,");
    expect(text).not.toMatch(/[235] tablets/);
  });

  it("both reminders of one minute alike where a rolling plan is due", async () => {
    const daily = plan("d", { dose: "1 tablets", unitsPerDose: 1 });
    const every3 = plan("r", {
      rrule: null,
      rollingIntervalDays: 3,
      dose: "3 tablets",
      unitsPerDose: 3,
    });
    for (const plans of [
      [daily, every3],
      [every3, daily],
    ]) {
      expect(
        await reminded("1 tablets", plans, "2026-01-10T07:00:00Z"),
      ).toContain("(amount unclear, see the plan,");
    }
    expect(await reminded("1 tablets", [every3, daily])).toContain(
      "(1 tablet,",
    );
  });
});

describe("a thousands separator", () => {
  it("is never read as a decimal", () => {
    expect(countInText("1,000 tablets")).toBeNull();
    expect(countInText("1,5 tablets")?.count).toBe(1.5);
  });
});
