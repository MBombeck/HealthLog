/**
 * The form's pick against the rule itself (`tests/kit/intake-slot-model.ts`),
 * over random schedules, days the clocks change and devices in other zones:
 * a take and a skip name the same dose, and never one the rule does not.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  attributeIntake,
  openSlotsOf,
  slotsForTake,
} from "@/components/medications/intake-form/slot-attribution";
import { shiftDateKey } from "@/lib/tz/format";
import { instantFromField } from "@/lib/tz/instant-field";
import { localDayWindow } from "@/lib/tz/local-day";

import {
  minutesToHm,
  modelSlot,
  seededRandom,
} from "../../../../tests/kit/intake-slot-model";

const HOUR = 3_600_000;
const DAYS: [string, string[]][] = [
  ["Europe/Berlin", ["2026-03-29", "2026-10-25", "2026-06-10"]],
  ["America/New_York", ["2026-03-08", "2026-11-01"]],
  ["America/Santiago", ["2026-09-06", "2026-04-04"]],
  ["Australia/Lord_Howe", ["2026-04-05", "2026-10-04"]],
  ["Asia/Kathmandu", ["2026-06-10"]],
];
const DEVICES = ["UTC", "America/Los_Angeles", "Pacific/Kiritimati"];

const deviceZone = process.env.TZ;
afterEach(() => {
  process.env.TZ = deviceZone;
});

describe("the form's pick", () => {
  it("is the dose the rule names, for a take and for a skip", () => {
    const random = seededRandom(2286);
    const below = (n: number) => Math.floor(random() * n);
    const wrong: string[] = [];
    let named = 0;
    for (let i = 0; i < 4000; i++) {
      const [zone, days] = DAYS[below(DAYS.length)];
      const day = days[below(days.length)];
      process.env.TZ = DEVICES[below(DEVICES.length)];
      const at = (key: string, hm: string) =>
        Date.parse(instantFromField(`${key}T${hm}`, zone)!);
      const step = random() < 0.5 ? 60 : 5;
      const someTime = () => minutesToHm(below(1440 / step) * step);
      const times = new Set(Array.from({ length: 1 + below(4) }, someTime));
      const typed = someTime();
      const taken = at(day, typed);
      const addedAt = random() < 0.5 ? 0 : at(day, someTime());
      const lasting = [0.5, 4, 5, 90][below(4)] * HOUR;
      const all = [-2, -1, 0, 1, 2].flatMap((d) =>
        [...times].map((hm) => {
          const slot = at(shiftDateKey(day, d), hm);
          const answered = random() < 0.35;
          return { at: slot, hm, answered, missedAfter: slot + lasting };
        }),
      );
      const wire = (s: (typeof all)[number]) => ({
        at: new Date(s.at).toISOString(),
        timeOfDay: s.hm,
        missedAfter: new Date(s.missedAfter).toISOString(),
      });
      const ledger = {
        rows: all
          .filter((s) => s.at >= addedAt || s.answered)
          .map((s) => ({
            ...wire(s),
            kind: "slot" as const,
            state: s.answered ? "taken" : "missed",
          })),
        earlierSlots: all
          .filter((s) => s.at < addedAt && !s.answered)
          .map(wire),
        addedAt: new Date(addedAt).toISOString(),
      };
      const window = localDayWindow(day, zone);
      const want = modelSlot(
        all.filter((s) => !s.answered),
        taken,
        window.dayStart.getTime(),
        addedAt,
      );
      if (want) named++;
      const takenAt = new Date(taken).toISOString();
      for (const skipped of [false, true]) {
        const a = attributeIntake({
          takenAt,
          slots: slotsForTake(
            openSlotsOf(ledger, window, takenAt),
            window,
            takenAt,
          ),
          skipped,
          countNear: true,
        });
        const got = "slot" in a ? a.slot.instant.getTime() : null;
        if (got !== (want?.at ?? null)) {
          wrong.push(
            `${zone} ${day} ${typed} [${[...times]}] skip ${skipped}: ${a.kind} ${got} instead of ${want?.at ?? "none"}`,
          );
        }
      }
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    // Most cases do name a dose, so an empty answer cannot pass for all.
    expect(named).toBeGreaterThan(2000);
  });
});
