/**
 * Which dose a snooze answers, read from the doses' own windows. One rule for
 * the reminder worker, the today list, the navigation count, the asks and
 * the Live Activity.
 */
import { describe, expect, it } from "vitest";

import {
  slotAnsweredBySnooze,
  slotsHeldBySnooze,
  slotsPutOffBySnooze,
} from "../snooze-scope";

const at = (clock: string, day = 28) =>
  new Date(`2026-07-${day}T${clock}:00.000Z`);
/** A daily dose on the default windows: due an hour early, missed after four. */
const dose = (clock: string, day = 28) => ({
  slotInstant: at(clock, day),
  dueAt: new Date(at(clock, day).getTime() - 3_600_000),
  missedAfter: new Date(at(clock, day).getTime() + 4 * 3_600_000),
});
const doses = [dose("18:00"), dose("08:00")];

describe("slotAnsweredBySnooze", () => {
  it("is the open dose, overdue ones included", () => {
    for (const clock of ["08:30", "11:30"]) {
      expect(slotAnsweredBySnooze(doses, at(clock))).toEqual(at("08:00"));
    }
  });

  it("is the next dose when none is open", () => {
    expect(slotAnsweredBySnooze(doses, at("06:00"))).toEqual(at("08:00"));
    expect(slotAnsweredBySnooze(doses, at("14:00"))).toEqual(at("18:00"));
    expect(slotAnsweredBySnooze(doses, at("23:30"))).toBeNull();
  });

  it("is the dose whose time has come where two windows overlap", () => {
    const close = [dose("08:00"), dose("09:00")];
    expect(slotAnsweredBySnooze(close, at("08:30"))).toEqual(at("08:00"));
    expect(slotAnsweredBySnooze(close, at("09:10"))).toEqual(at("09:00"));
  });

  it("finds a weekly dose days after its time", () => {
    const weekly = {
      slotInstant: at("08:00", 20),
      dueAt: at("08:00", 19),
      missedAfter: at("08:00", 25),
    };
    expect(slotAnsweredBySnooze([weekly], at("19:00", 22))).toEqual(
      weekly.slotInstant,
    );
  });
});

describe("slotsPutOffBySnooze", () => {
  const putOff = (all: typeof doses, snoozedAt: Date) =>
    [...slotsPutOffBySnooze(all, snoozedAt)].map((t) =>
      new Date(t).toISOString().slice(11, 16),
    );

  it("brings back every open dose the snooze held", () => {
    const close = [dose("08:00"), dose("09:00")];
    expect(putOff(close, at("09:10"))).toEqual(["08:00", "09:00"]);
    // The 09:00 dose was never held, so it keeps its own reminders.
    expect(putOff(close, at("08:30"))).toEqual(["08:00"]);
  });

  it("brings back neither a dose that was still ahead nor a missed one", () => {
    expect(putOff(doses, at("06:00"))).toEqual([]);
    expect(putOff(doses, at("14:00"))).toEqual([]);
  });
});

describe("slotsHeldBySnooze", () => {
  const held = (snoozedAt: Date, snoozedUntil: Date | null, now: Date) =>
    [...slotsHeldBySnooze({ snoozedUntil, snoozedAt, doses, now })].map((t) =>
      new Date(t).toISOString().slice(11, 16),
    );

  it("holds the answered dose while the snooze runs, and no later one", () => {
    // Put off when it was overdue: the evening dose stays reminded.
    expect(held(at("10:30"), at("23:59"), at("18:30"))).toEqual(["08:00"]);
    expect(held(at("10:30"), at("11:00"), at("11:00"))).toEqual([]);
    expect(held(at("10:30"), null, at("10:31"))).toEqual([]);
  });

  it("holds the next dose, and an older one with it, when none was open", () => {
    expect(held(at("14:00"), at("18:30"), at("18:10")).sort()).toEqual([
      "08:00",
      "18:00",
    ]);
  });
});
