import { describe, expect, it } from "vitest";

import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import {
  rollingPlansOf,
  type PlanRow,
} from "@/lib/medications/scheduling/rolling-plans";
import { placesPlansSince } from "@/lib/medications/scheduling/rolling-plans-recent";
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
} from "@/lib/medications/scheduling/worker-helpers";
import { wallClockInTz } from "@/lib/tz/wall-clock";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A small seeded generator (mulberry32): the same histories on every run. */
function randomOf(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    int: (from: number, to: number) =>
      from + Math.floor(next() * (to - from + 1)),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!,
  };
}

const TIMES = ["02:30", "03:30", "06:30", "08:00", "20:00", "23:50"];
const plan = (id: string, over: object): CanonicalSchedule =>
  buildCanonicalSchedule({
    id,
    windowStart: "08:00",
    windowEnd: "08:00",
    timesOfDay: ["08:00"],
    daysOfWeek: null,
    reminderGraceMinutes: null,
    rrule: null,
    rollingIntervalDays: null,
    ...over,
  });

/** Months of doses as people record them: on the slot, late, beside it. */
function history(seed: number) {
  const { chance, int, pick } = randomOf(seed);
  const zones = ["Europe/Berlin", "Europe/London", "America/New_York"];
  const timeZone = pick([...zones, "Asia/Tokyo"]);
  // The doses before a move are stored on the hours of the old zone.
  const before = chance(0.2) ? pick(zones) : timeZone;
  const start = Date.parse("2026-01-10T12:00:00Z") + int(0, 200) * DAY;
  const days = int(130, 500);
  const moved = int(0, days);
  const now = start + days * DAY;
  const local = (day: number, time: string) => {
    const zone = day < moved ? before : timeZone;
    const [h, m] = time.split(":").map(Number);
    const guess = start + day * DAY;
    const { hour, minute } = wallClockInTz(new Date(guess), zone);
    return guess + ((h! - hour) * 60 + m! - minute) * MINUTE;
  };
  const times = [...TIMES].sort(() => (chance(0.5) ? 1 : -1));
  const sloppy = pick([0, 0.02, 0.1, 0.1, 0.3]);
  const rows: PlanRow[] = [];
  const record = (slot: number, wide: number) => {
    if (slot > now || chance(sloppy)) return;
    const at = slot + int(-wide, wide * 2) * MINUTE;
    const own = chance(sloppy);
    if (chance(sloppy)) {
      const decided = slot + int(0, 300) * MINUTE;
      rows.push({
        scheduledFor: new Date(own ? decided : slot),
        takenAt: null,
        skipped: true,
        autoMissed: chance(0.2),
        updatedAt: new Date(decided),
      });
      return;
    }
    rows.push({
      scheduledFor: new Date(own ? at : slot),
      takenAt: new Date(at),
      skipped: false,
      attributionSource: own && chance(0.5) ? "USER_PIN" : "AUTO",
    });
  };
  const schedules: CanonicalSchedule[] = [];
  const rolling = pick([1, 2, 2]);
  for (let i = 0; i < rolling; i++) {
    const time = chance(0.05) ? times[2]! : times[i]!;
    const interval = pick([1, 2, 7, 7, 14, 28, 90, 180]);
    // Given up without a word: its last dose stays open.
    const until = chance(0.1) ? int(0, days) : days;
    schedules.push(
      plan(`r${i}`, { timesOfDay: [time], rollingIntervalDays: interval }),
    );
    for (let day = int(0, interval); day < until; day += interval) {
      if (chance(sloppy)) day += int(1, 3);
      record(local(day, time), 90);
    }
  }
  if (rolling === 1 || chance(0.6)) {
    const own = times.slice(2, 2 + int(1, 2));
    schedules.push(plan("f", { timesOfDay: own }));
    for (let day = 0; day < days; day++) {
      for (const time of own) record(local(day, time), 60);
    }
  }
  for (let extra = int(0, 20 * sloppy); extra > 0; extra--) {
    record(start + int(0, days * 24 * 60) * MINUTE, 5);
  }
  return { schedules, rows, timeZone, start, now, int, pick };
}

describe("the recent part of a history", () => {
  it("places the plans as the whole one does wherever it is said to", () => {
    let settled = 0;
    const seeds = 400;
    for (let seed = 1; seed <= seeds; seed++) {
      const h = history(seed);
      const ctx = buildRecurrenceContext({
        medication: {
          id: "m",
          startsOn: new Date(h.start - DAY),
          endsOn: null,
          endedAt: null,
          oneShot: false,
          createdAt: new Date(h.start - DAY),
        },
        userTz: h.timeZone,
        lastIntakeAt: null,
      });
      const since = new Date(h.now - h.int(0, 40) * DAY);
      const from = new Date(
        since.getTime() - h.int(2, h.pick([20, 120])) * DAY,
      );
      const rows = h.rows.filter(
        (r) => r.scheduledFor >= from || (r.takenAt && r.takenAt >= from),
      );
      const { schedules, timeZone } = h;
      if (!placesPlansSince({ schedules, rows, timeZone, from, since })) {
        continue;
      }
      settled++;
      const read = (some: readonly PlanRow[]) =>
        [...rollingPlansOf({ schedules, ctx, rows: some })!].map(
          ([id, { takes, anchor, skipped }]) => ({
            id,
            anchor,
            // The one the first dose since is counted from, and all after it.
            takes: takes.slice(
              Math.max(
                0,
                takes.findLastIndex((t) => t < since),
              ),
            ),
            skipped: skipped!.filter((s) => s >= since),
          }),
        );
      expect(read(rows), `history ${seed}`).toEqual(read(h.rows));
    }
    expect(settled).toBeGreaterThan(seeds / 5);
  });

  const weekly = plan("w", { rollingIntervalDays: 7 });
  const daily = plan("d", { timesOfDay: ["20:00"] });
  const day = (n: number, hour = 6) => new Date(Date.UTC(2026, 6, n, hour));
  const taken = (slot: Date): PlanRow => ({
    scheduledFor: slot,
    takenAt: new Date(slot.getTime() + 5 * MINUTE),
    skipped: false,
  });
  const ask = (over: Partial<Parameters<typeof placesPlansSince>[0]>) =>
    placesPlansSince({
      schedules: [weekly, daily],
      rows: [taken(day(10)), taken(day(11, 18))],
      timeZone: "Europe/Berlin",
      from: day(1),
      since: day(15),
      ...over,
    });

  it("is enough from a take on the plan's own slot", () => {
    expect(ask({})).toBe(true);
  });

  it("is not while a dose in between may be either plan's", () => {
    const other = plan("o", { timesOfDay: ["12:00"], rollingIntervalDays: 14 });
    const schedules = [weekly, other, daily];
    const both = [taken(day(5)), taken(day(8, 10))];
    expect(ask({ schedules, rows: both })).toBe(true);
    // Recorded for no dose, before the other plan has one to stand on.
    const loose = { ...taken(day(7, 9)), takenAt: day(7, 9) };
    expect(ask({ schedules, rows: [...both, loose] })).toBe(false);
  });

  it.each<[string, Parameters<typeof ask>[0]]>([
    ["no take of the plan is in it", { rows: [taken(day(11, 18))] }],
    ["the take is later than what is asked", { since: day(10) }],
    [
      "both plans share a time",
      { schedules: [weekly, plan("d", { timesOfDay: ["08:00"] })] },
    ],
    [
      "the plan was changed in it",
      {
        revisions: [
          {
            validFrom: day(1),
            validUntil: day(5),
            supersededByRevisionId: null,
            payload: [],
          } as never,
        ],
      },
    ],
    [
      "the only take was recorded on no slot",
      { rows: [{ ...taken(day(10)), takenAt: day(10) }] },
    ],
  ])("is not when %s", (_, over) => {
    expect(ask(over)).toBe(false);
  });
});
