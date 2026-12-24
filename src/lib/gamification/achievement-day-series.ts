/**
 * Day series for the achievement builder: the local day keys a badge counts,
 * the first moment on each day, the date a count or streak target was first
 * reached, and the illness days a streak may lapse across. Pure, over the
 * badge owner's own time zone.
 */
import { userDayKey } from "@/lib/tz/format";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Every local day key covered by an illness episode (onset day
 * through the resolved day, or through `now` while ongoing), inclusive on
 * both ends. These are the days a streak is allowed to lapse across without
 * breaking (the Rest Mode freeze). Uses the same `tz` day anchoring every
 * other streak series uses (DATAINT M4 — was hardcoded Berlin), so the
 * frozen days line up with the qualifying days exactly.
 */
export function collectIllnessDayKeys(
  episodes: Array<{ onsetAt: Date; resolvedAt: Date | null }>,
  now: Date,
  tz: string,
): Set<string> {
  const frozen = new Set<string>();
  for (const ep of episodes) {
    const startSerial = dayKeyToSerial(userDayKey(ep.onsetAt, tz));
    const endSerial = dayKeyToSerial(userDayKey(ep.resolvedAt ?? now, tz));
    for (let serial = startSerial; serial <= endSerial; serial++) {
      frozen.add(serialToDayKey(serial));
    }
  }
  return frozen;
}

export function dayKeyToSerial(dayKey: string): number {
  const [year, month, day] = dayKey.split("-").map(Number);
  return Date.UTC(year, month - 1, day) / DAY_MS;
}

export function serialToDayKey(serial: number): string {
  const date = new Date(serial * DAY_MS);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function dayKeyToDate(dayKey: string): Date {
  const [year, month, day] = dayKey.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
}

export function findCountCompletionDate(
  dates: Date[],
  target: number,
): Date | null {
  if (dates.length < target) return null;
  const sorted = [...dates].sort((a, b) => a.getTime() - b.getTime());
  return sorted[target - 1] ?? null;
}

export function findStreakCompletionDate(
  dayKeys: string[],
  target: number,
  firstDateByDay: Map<string, Date>,
): Date | null {
  if (dayKeys.length === 0) return null;

  let streak = 1;
  if (target === 1) {
    return firstDateByDay.get(dayKeys[0]) ?? null;
  }

  for (let i = 1; i < dayKeys.length; i++) {
    const previous = dayKeyToSerial(dayKeys[i - 1]);
    const current = dayKeyToSerial(dayKeys[i]);
    streak = current - previous === 1 ? streak + 1 : 1;

    if (streak >= target) {
      return firstDateByDay.get(dayKeys[i]) ?? null;
    }
  }

  return null;
}

export function toDaySeries(dayKeys: string[]): {
  dayKeys: string[];
  firstDateByDay: Map<string, Date>;
} {
  const sortedKeys = [...new Set(dayKeys)].sort();
  const firstDateByDay = new Map<string, Date>(
    sortedKeys.map((key) => [key, dayKeyToDate(key)]),
  );

  return {
    dayKeys: sortedKeys,
    firstDateByDay,
  };
}

export function getEventDaySeries(
  dates: Date[],
  tz: string,
): {
  dayKeys: string[];
  firstDateByDay: Map<string, Date>;
} {
  const firstDateByDay = new Map<string, Date>();

  for (const date of dates) {
    const dayKey = userDayKey(date, tz);
    const existing = firstDateByDay.get(dayKey);

    if (!existing || date < existing) {
      firstDateByDay.set(dayKey, date);
    }
  }

  return {
    dayKeys: Array.from(firstDateByDay.keys()).sort(),
    firstDateByDay,
  };
}
