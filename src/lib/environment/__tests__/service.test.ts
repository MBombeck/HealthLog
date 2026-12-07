/**
 * v1.25 — conservative location resolution.
 *
 * Pins the precedence (explicit period → [DEVICE, reserved] → the home that
 * counted for the day → SKIP) and the conservative default backfill range. The whole
 * point is that a past day is NEVER attributed to the current home unless the
 * home was already effective on that day; otherwise it is skipped and left to an
 * explicit location period. `@/lib/db` + the Open-Meteo client are stubbed so
 * the pure functions import without touching Postgres or the network.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/environment/open-meteo", () => ({
  fetchDailyEnvironment: vi.fn(),
}));

import {
  resolveLocationForDay,
  defaultBackfillRange,
  homeStretchForDay,
  type HomeStretch,
} from "../service";

const HOME = { lat: 52.5, lon: 13.4, label: "Home City" };
const SECOND = { lat: 48.1, lon: 11.6, label: "Second City" };

/** One home, effective from 2026-03-01. */
const HOMES: HomeStretch[] = [{ from: "2026-03-01", location: HOME }];

const PERIOD = {
  startDate: "2026-01-10",
  endDate: "2026-01-20",
  lat: 28.1,
  lon: -15.4,
  label: "Past City",
};

describe("resolveLocationForDay (conservative)", () => {
  it("uses an explicit location period covering the day", () => {
    const r = resolveLocationForDay("2026-01-15", HOMES, [PERIOD]);
    expect(r).toEqual({
      lat: PERIOD.lat,
      lon: PERIOD.lon,
      label: PERIOD.label,
      source: "TRAVEL",
    });
  });

  it("honours an explicit period even before the first home", () => {
    // The period (Jan) predates the first home (Mar) — it must still win,
    // since it is the mechanism for correcting history.
    const r = resolveLocationForDay("2026-01-12", HOMES, [PERIOD]);
    expect(r?.source).toBe("TRAVEL");
  });

  it("uses the home for a day on or after its activation when no period covers it", () => {
    const r = resolveLocationForDay("2026-03-02", HOMES, [PERIOD]);
    expect(r).toEqual({ ...HOME, source: "HOME" });
  });

  it("uses the home on the exact activation day (inclusive boundary)", () => {
    expect(resolveLocationForDay("2026-03-01", HOMES, [])?.source).toBe("HOME");
  });

  it("SKIPS a day before the first activation rather than fabricating one", () => {
    expect(resolveLocationForDay("2026-02-15", HOMES, [])).toBeNull();
  });

  it("skips when no home and no covering period", () => {
    expect(resolveLocationForDay("2026-05-01", [], [])).toBeNull();
  });

  it("skips a day whose home does not open on this host (fail closed)", () => {
    const homes: HomeStretch[] = [
      { from: "2026-03-01", location: HOME },
      { from: "2026-04-01", location: null },
    ];
    expect(resolveLocationForDay("2026-04-02", homes, [])).toBeNull();
    // The day before the unreadable stretch keeps its own home.
    expect(resolveLocationForDay("2026-03-31", homes, [])?.label).toBe(
      HOME.label,
    );
  });
});

describe("several homes (#1759)", () => {
  const homes: HomeStretch[] = [
    { from: "2026-03-01", location: HOME },
    { from: "2026-03-10", location: SECOND },
    { from: "2026-03-20", location: HOME },
  ];

  it("gives each day the home of the latest activation on or before it", () => {
    expect(resolveLocationForDay("2026-03-09", homes, [])?.label).toBe(
      HOME.label,
    );
    expect(resolveLocationForDay("2026-03-10", homes, [])?.label).toBe(
      SECOND.label,
    );
    expect(resolveLocationForDay("2026-03-19", homes, [])?.label).toBe(
      SECOND.label,
    );
    expect(resolveLocationForDay("2026-03-20", homes, [])?.label).toBe(
      HOME.label,
    );
    expect(resolveLocationForDay("2026-12-01", homes, [])?.label).toBe(
      HOME.label,
    );
  });

  it("still lets a travel period win over the home of the day", () => {
    const trip = { ...PERIOD, startDate: "2026-03-12", endDate: "2026-03-14" };
    expect(resolveLocationForDay("2026-03-13", homes, [trip])?.source).toBe(
      "TRAVEL",
    );
    expect(resolveLocationForDay("2026-03-15", homes, [trip])?.label).toBe(
      SECOND.label,
    );
  });

  it("finds no stretch before the first activation", () => {
    expect(homeStretchForDay("2026-02-28", homes)).toBeNull();
    expect(homeStretchForDay("2026-03-01", homes)?.from).toBe("2026-03-01");
  });
});

describe("defaultBackfillRange (conservative)", () => {
  it("spans [first home day .. today]", () => {
    const today = new Date("2026-06-28T00:00:00Z");
    expect(defaultBackfillRange("2026-03-01", today)).toEqual({
      startDate: "2026-03-01",
      endDate: "2026-06-28",
    });
  });

  it("returns null when no home ever counted", () => {
    expect(defaultBackfillRange(null)).toBeNull();
  });
});
