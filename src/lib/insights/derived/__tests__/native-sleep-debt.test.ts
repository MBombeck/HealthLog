/**
 * Which sleep debt a user sees: the device's own or HealthLog's balance.
 * The pick is the user's `sleepDebt` source ladder, nothing else.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: { measurement: { findMany } },
}));

import {
  NATIVE_SLEEP_DEBT_MAX_AGE_MS,
  loadNativeSleepDebt,
  pickNativeSleepDebt,
  type NativeSleepDebtRow,
} from "../native-sleep-debt";

const NIGHT = new Date("2026-06-14T06:30:00Z");
const EARLIER = new Date("2026-06-13T06:10:00Z");

function row(
  type: "SLEEP_DEBT" | "SLEEP_NEED",
  value: number,
  measuredAt: Date = NIGHT,
  source: NativeSleepDebtRow["source"] = "WHOOP",
): NativeSleepDebtRow {
  return { type, source, value, measuredAt };
}

describe("pickNativeSleepDebt", () => {
  it("takes the band's debt and the need of the same record on the default ladder", () => {
    expect(
      pickNativeSleepDebt(
        [row("SLEEP_DEBT", 64.6), row("SLEEP_NEED", 505)],
        null,
      ),
    ).toEqual({ source: "WHOOP", debtMinutes: 65, needMinutes: 505 });
  });

  it("takes the latest record when two nights fall inside the window", () => {
    const picked = pickNativeSleepDebt(
      [
        row("SLEEP_DEBT", 120, EARLIER),
        row("SLEEP_NEED", 560, EARLIER),
        row("SLEEP_DEBT", 20),
        row("SLEEP_NEED", 470),
      ],
      null,
    );
    expect(picked).toEqual({
      source: "WHOOP",
      debtMinutes: 20,
      needMinutes: 470,
    });
  });

  it("keeps a settled debt of zero as the band's figure", () => {
    expect(pickNativeSleepDebt([row("SLEEP_DEBT", 0)], null)).toEqual({
      source: "WHOOP",
      debtMinutes: 0,
      needMinutes: null,
    });
  });

  it("does not pair the debt with another night's need", () => {
    const picked = pickNativeSleepDebt(
      [row("SLEEP_DEBT", 45), row("SLEEP_NEED", 560, EARLIER)],
      null,
    );
    expect(picked?.needMinutes).toBeNull();
  });

  it("yields to the computed balance when the user ranks it first", () => {
    const priority = {
      metricPriority: { sleepDebt: ["COMPUTED", "WHOOP", "OURA", "POLAR"] },
    };
    expect(pickNativeSleepDebt([row("SLEEP_DEBT", 65)], priority)).toBeNull();
  });

  it("is null without a debt row, whatever else the window holds", () => {
    expect(pickNativeSleepDebt([], null)).toBeNull();
    expect(pickNativeSleepDebt([row("SLEEP_NEED", 505)], null)).toBeNull();
  });

  it("ignores a debt from a source that is not a supplier", () => {
    expect(
      pickNativeSleepDebt([row("SLEEP_DEBT", 65, NIGHT, "MANUAL")], null),
    ).toBeNull();
  });

  it("refuses a negative or non-finite value", () => {
    expect(pickNativeSleepDebt([row("SLEEP_DEBT", -5)], null)).toBeNull();
    expect(
      pickNativeSleepDebt([row("SLEEP_DEBT", Number.NaN)], null),
    ).toBeNull();
  });
});

describe("loadNativeSleepDebt", () => {
  beforeEach(() => {
    findMany.mockReset();
  });

  it("reads only live debt and need rows from the last 36 hours", async () => {
    findMany.mockResolvedValue([row("SLEEP_DEBT", 65), row("SLEEP_NEED", 505)]);
    const now = new Date("2026-06-14T12:00:00Z");

    const picked = await loadNativeSleepDebt("user-1", null, now);

    expect(picked).toEqual({
      source: "WHOOP",
      debtMinutes: 65,
      needMinutes: 505,
    });
    const where = findMany.mock.calls[0]![0].where;
    expect(where).toMatchObject({
      userId: "user-1",
      type: { in: ["SLEEP_DEBT", "SLEEP_NEED"] },
      deletedAt: null,
    });
    expect(where.measuredAt.gte.getTime()).toBe(
      now.getTime() - NATIVE_SLEEP_DEBT_MAX_AGE_MS,
    );
    expect(where.measuredAt.lte.getTime()).toBe(now.getTime());
  });

  it("is null for a user whose band has no night inside the window", async () => {
    findMany.mockResolvedValue([]);
    expect(await loadNativeSleepDebt("user-1", null)).toBeNull();
  });
});
