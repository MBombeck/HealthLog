import type { CadenceKind, CadenceSubControls, CadenceValue } from "./types";

/**
 * Map a (kind, subControls) pair to a `CadenceValue`.
 *
 * Defaults:
 *   - `weekdays` / `everyNWeeks` with no days selected → default to
 *     `[MO]` so the encoded RRULE is always valid.
 *   - `yearly` with no date set → uses Jan 1 placeholder
 *     (`FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=1`); the wizard should still
 *     gate the "continue" button until the user picks a real date.
 */
export function encodeCadence(
  kind: CadenceKind,
  sub: CadenceSubControls,
): CadenceValue {
  switch (kind) {
    case "daily":
      return {
        kind,
        rrule: "FREQ=DAILY",
        rollingIntervalDays: null,
        oneShot: false,
      };
    case "weekdays": {
      const days = sub.weekdays.length > 0 ? sub.weekdays : ["MO"];
      return {
        kind,
        rrule: `FREQ=WEEKLY;BYDAY=${days.join(",")}`,
        rollingIntervalDays: null,
        oneShot: false,
      };
    }
    case "everyNWeeks": {
      const days = sub.weekdays.length > 0 ? sub.weekdays : ["MO"];
      const n = clamp(sub.intervalWeeks, 1, 52);
      return {
        kind,
        rrule: `FREQ=WEEKLY;INTERVAL=${n};BYDAY=${days.join(",")}`,
        rollingIntervalDays: null,
        oneShot: false,
      };
    }
    case "monthly": {
      const d = clamp(sub.dayOfMonth, 1, 31);
      return {
        kind,
        rrule: `FREQ=MONTHLY;BYMONTHDAY=${d}`,
        rollingIntervalDays: null,
        oneShot: false,
      };
    }
    case "everyNMonths": {
      const n = clamp(sub.intervalMonths, 1, 12);
      const d = clamp(sub.dayOfMonth, 1, 31);
      return {
        kind,
        rrule: `FREQ=MONTHLY;INTERVAL=${n};BYMONTHDAY=${d}`,
        rollingIntervalDays: null,
        oneShot: false,
      };
    }
    case "yearly": {
      const parsed = parseIsoDate(sub.yearlyDate);
      const month = parsed?.month ?? 1;
      const day = parsed?.day ?? 1;
      return {
        kind,
        rrule: `FREQ=YEARLY;BYMONTH=${month};BYMONTHDAY=${day}`,
        rollingIntervalDays: null,
        oneShot: false,
      };
    }
    case "rolling": {
      const n = clamp(sub.rollingDays, 1, 365);
      return {
        kind,
        rrule: null,
        rollingIntervalDays: n,
        oneShot: false,
      };
    }
    case "oneShot":
      return {
        kind,
        rrule: null,
        rollingIntervalDays: null,
        oneShot: true,
      };
  }
}

function clamp(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function parseIsoDate(
  s: string,
): { year: number; month: number; day: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split("-").map(Number);
  if (!y || !m || !d) return null;
  return { year: y, month: m, day: d };
}
