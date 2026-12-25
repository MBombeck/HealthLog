/**
 * The card reads the server-resolved open dose only. The pill, the status
 * the escalation reads and the slot the take records come from
 * `currentDose`; the card compares its instants with the clock so a dose
 * fetched minutes ago still turns due, overdue or missed on time.
 */
import { describe, expect, it } from "vitest";

import {
  cardDisplayedSlot,
  cardTakeSlot,
  cardWindowPill,
  liveDoseState,
  slotLabel,
} from "../pill";
import { openDoseStateAt } from "../resolve";
import { readSource } from "@/__tests__/helpers/source-files";

const SLOT = "2026-11-21T13:59:00.000Z";
const dose = {
  state: "due",
  targetAt: SLOT,
  dueAt: "2026-11-21T12:59:00.000Z",
  overdueSince: "2026-11-21T14:59:00.000Z",
  missedAfter: "2026-11-21T17:59:00.000Z",
};
const at = (iso: string) => new Date(iso);

describe("liveDoseState", () => {
  it("moves an open dose along its own instants", () => {
    const pending = { ...dose, state: "upcoming" };
    expect(liveDoseState(pending, at("2026-11-21T12:00:00Z"))).toBe("pending");
    expect(liveDoseState(pending, at("2026-11-21T13:00:00Z"))).toBe("due");
    expect(liveDoseState(dose, at("2026-11-21T15:00:00Z"))).toBe("overdue");
    expect(liveDoseState(dose, at("2026-11-21T18:00:00Z"))).toBe("missed");
  });

  it("keeps a recorded state", () => {
    const taken = { ...dose, state: "taken" };
    expect(liveDoseState(taken, at("2026-11-21T13:00:00Z"))).toBe("taken");
    expect(liveDoseState(null, at("2026-11-21T13:00:00Z"))).toBeNull();
  });
});

describe("cardWindowPill", () => {
  it("shows the dose window while due", () => {
    expect(cardWindowPill(dose, at("2026-11-21T14:10:00Z"), "UTC")).toEqual({
      status: "in_window",
      windowStart: "12:59",
      windowEnd: "14:59",
    });
  });

  it("names the slot's time once overdue, not the closed window", () => {
    expect(cardWindowPill(dose, at("2026-11-21T15:00:00Z"), "UTC")).toEqual({
      status: "late",
      windowStart: "13:59",
      windowEnd: "13:59",
    });
  });

  it("escalates past the on-time window, and past its midpoint", () => {
    expect(
      cardWindowPill(dose, at("2026-11-21T15:00:00Z"), "UTC")?.status,
    ).toBe("late");
    expect(
      cardWindowPill(dose, at("2026-11-21T16:30:00Z"), "UTC")?.status,
    ).toBe("very_late");
  });

  it("no pill before the window, after the miss cutoff, or without a dose", () => {
    const pending = { ...dose, state: "upcoming" };
    expect(cardWindowPill(pending, at("2026-11-21T12:00:00Z"), "UTC")).toBe(
      null,
    );
    expect(cardWindowPill(dose, at("2026-11-21T18:00:00Z"), "UTC")).toBe(null);
    expect(cardWindowPill(undefined, at("2026-11-21T14:00:00Z"), "UTC")).toBe(
      null,
    );
  });
});

describe("liveDoseState speaks the resolver's vocabulary", () => {
  it("names the states as the resolver does, pending and taken_late included", () => {
    const pending = { ...dose, state: "upcoming" };
    expect(liveDoseState(pending, at("2026-11-21T12:00:00Z"))).toBe("pending");
    expect(
      liveDoseState(
        { ...dose, state: "taken", takenLate: true },
        at("2026-11-21T18:00:00Z"),
      ),
    ).toBe("taken_late");
    expect(liveDoseState(undefined, at("2026-11-21T14:00:00Z"))).toBeNull();
  });

  it("agrees with the resolver on every boundary instant", () => {
    const instants = {
      dueAt: new Date(dose.dueAt),
      overdueSince: new Date(dose.overdueSince),
      missedAfter: new Date(dose.missedAfter),
    };
    for (const iso of [
      "2026-11-21T12:58:59.999Z",
      dose.dueAt,
      dose.overdueSince,
      "2026-11-21T14:59:00.001Z",
      dose.missedAfter,
      "2026-11-21T17:59:00.001Z",
    ]) {
      expect(liveDoseState(dose, at(iso)), iso).toBe(
        openDoseStateAt(instants, at(iso)),
      );
    }
  });
});

describe("the dose ladder exists once", () => {
  it("pill.ts compares no instants of its own: it calls openDoseStateAt", () => {
    const source = readSource("src/lib/medications/dose-state/pill.ts", [
      "openDoseStateAt(",
      "export function liveDoseState",
    ]);
    // The ladder's comparisons (`t < dueAt`, `<= overdueSince`, `<=
    // missedAfter`) belong to `resolve.ts` alone.
    expect(source).not.toMatch(/[<>]=?\s*(dueAt|overdueSince|missedAfter)\b/);
  });
});

describe("cardDisplayedSlot", () => {
  const tomorrow = "2026-11-22T13:59:00.000Z";

  it("records the open slot while due, overdue or missed", () => {
    for (const now of ["14:10", "15:30", "18:30"]) {
      expect(
        cardDisplayedSlot(dose, tomorrow, at(`2026-11-21T${now}:00Z`)),
      ).toEqual(at(SLOT));
    }
  });

  it("records the next due slot otherwise, and nothing without either", () => {
    const pending = { ...dose, state: "upcoming" };
    expect(
      cardDisplayedSlot(pending, tomorrow, at("2026-11-21T12:00:00Z")),
    ).toEqual(at(tomorrow));
    expect(cardDisplayedSlot(undefined, null, at("2026-11-21T12:00:00Z"))).toBe(
      null,
    );
  });
});

describe("cardTakeSlot: the dose a control records", () => {
  const T = (clock: string) => `2026-11-21T${clock}:00.000Z`;
  const shown = (clock: string, state = "upcoming") => {
    const t = Date.parse(T(clock));
    const iso = (h: number) => new Date(t + h * 3_600_000).toISOString();
    return {
      state,
      targetAt: T(clock),
      dueAt: iso(-1),
      overdueSince: iso(1),
      missedAfter: iso(4),
    };
  };

  it("takes a past dose whose window closed, and says it is not the shown one", () => {
    const dose = { ...shown("18:00"), pastOpenAt: T("08:00") };
    expect(
      cardTakeSlot(dose, { nextDueAt: T("18:00") }, at(T("12:30"))),
    ).toEqual({
      at: at(T("08:00")),
      binding: "slot",
      named: true,
    });
    // What the card shows, and what "take all due" records, stays.
    expect(cardDisplayedSlot(dose, T("18:00"), at(T("12:30")))).toEqual(
      at(T("18:00")),
    );
  });

  it.each([
    // [clock, the dose]: the 14:00 dose wins from an hour ahead on, not before.
    ["12:59", "08:00"],
    ["13:00", "14:00"],
    ["13:05", "14:00"],
  ])("at %s of 08:00 and 14:00 it records %s", (clock, slot) => {
    const dose = { ...shown("14:00"), pastOpenAt: T("08:00") };
    expect(
      cardTakeSlot(dose, { nextDueAt: T("14:00") }, at(T(clock)))?.at,
    ).toEqual(at(T(slot)));
  });

  it("keeps the past dose when both are as near", () => {
    const dose = { ...shown("08:00", "due"), pastOpenAt: T("08:00") };
    const slot = cardTakeSlot(dose, { nextDueAt: T("09:00") }, at(T("08:30")));
    expect(slot).toEqual({ at: at(T("08:00")), binding: "slot" });
  });

  it("pins a coming dose over the open one the card shows, and names it", () => {
    const dose = { ...shown("08:00", "overdue"), pastOpenAt: T("08:00") };
    expect(
      cardTakeSlot(dose, { nextDueAt: T("12:00") }, at(T("11:05"))),
    ).toEqual({
      at: at(T("12:00")),
      binding: "pinned",
      named: true,
    });
  });

  it.each([
    // [last take, tap, the next dose, asks]
    ["08:00", "08:02", "12:00", true],
    ["08:00", "08:15", "12:00", true],
    ["08:00", "08:16", "12:00", false],
    ["08:00", "08:02", "09:02", false],
    ["08:00", "08:02", "09:03", true],
  ])("taken %s, tapped %s, next %s: asks %s", (taken, clock, next, asks) => {
    const slot = cardTakeSlot(
      shown(next),
      { nextDueAt: T(next), lastTakenAt: T(taken) },
      at(T(clock)),
    );
    expect(slot?.at).toEqual(at(T(next)));
    expect(slot?.asks ?? false).toBe(asks);
  });

  it("records a past open dose however recent the last take", () => {
    const dose = { ...shown("18:00"), pastOpenAt: T("08:00") };
    const slot = cardTakeSlot(
      dose,
      { nextDueAt: T("18:00"), lastTakenAt: T("12:29") },
      at(T("12:30")),
    );
    expect(slot?.at).toEqual(at(T("08:00")));
    expect(slot?.asks).toBeUndefined();
  });

  it("names no time while the control records the shown dose", () => {
    const time = () => "08:00";
    const slot = { at: at(T("08:00")), binding: "slot" as const };
    expect(slotLabel("Take", slot, time)).toBe("Take");
    expect(slotLabel("Take", { ...slot, named: true }, time)).toBe(
      "Take (08:00)",
    );
  });
});
