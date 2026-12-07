/**
 * The screen-time days of an account, for the breakdown on
 * `/insights/screen-time`: the day figures from the measurements, what the
 * minutes went to from `ScreenTimeDay`.
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import { decryptFromBytes } from "@/lib/ai/coach/bytes-codec";
import { getEvent } from "@/lib/logging/context";
import {
  SCREEN_TIME_CATEGORIES,
  type ScreenTimeCategory,
} from "@/lib/screen-time/categories";
import { dateOnlyKey, dateOnlyWindow } from "@/lib/tz/date-only";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import type {
  ScreenTimeDayDto,
  ScreenTimeResponse,
} from "@/lib/validations/screen-time";

const FIGURES = [
  "SCREEN_TIME",
  "SCREEN_TIME_EVENING",
  "PHONE_UNLOCKS",
] as const;
const CATEGORY_SET: ReadonlySet<string> = new Set(SCREEN_TIME_CATEGORIES);

type App = NonNullable<ScreenTimeDayDto["apps"]>[number];

/** The sealed app level of a day; null when it cannot be opened. */
function openApps(sealed: Uint8Array | null): App[] | null {
  if (!sealed || sealed.byteLength === 0) return null;
  try {
    const parsed: unknown = JSON.parse(decryptFromBytes(sealed));
    if (!Array.isArray(parsed)) return null;
    return parsed.flatMap((a): App[] => {
      if (typeof a !== "object" || a === null) return [];
      const {
        package: pkg,
        label,
        category,
        minutes,
      } = a as Record<string, unknown>;
      if (typeof pkg !== "string" || typeof minutes !== "number") return [];
      return [
        {
          package: pkg,
          label: typeof label === "string" ? label : null,
          category: (typeof category === "string" && CATEGORY_SET.has(category)
            ? category
            : "other") as ScreenTimeCategory,
          minutes: Math.max(0, Math.round(minutes)),
        },
      ];
    });
  } catch {
    // Never the value: a key this server lacks, or a damaged row.
    getEvent()?.addWarning("screen-time apps could not be opened");
    return null;
  }
}

function categoriesOf(raw: unknown): ScreenTimeDayDto["categories"] {
  const out: ScreenTimeDayDto["categories"] = {};
  if (typeof raw !== "object" || raw === null) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (CATEGORY_SET.has(key) && typeof value === "number" && value > 0) {
      out[key as ScreenTimeCategory] = Math.round(value);
    }
  }
  return out;
}

export async function readScreenTimeDays(
  prisma: PrismaClient,
  input: {
    userId: string;
    timezone: string;
    days: number;
    /** False for someone reading a shared record: no app names. */
    includeApps: boolean;
    now?: Date;
  },
): Promise<ScreenTimeResponse> {
  const today = userDayKey(input.now ?? new Date(), input.timezone);
  const fromKey = shiftDateKey(today, -(input.days - 1));
  const [rows, figures] = await Promise.all([
    prisma.screenTimeDay.findMany({
      where: { userId: input.userId, day: dateOnlyWindow(fromKey, today) },
      orderBy: { day: "asc" },
      select: {
        day: true,
        partial: true,
        categories: true,
        appsEncrypted: input.includeApps,
      },
    }),
    prisma.measurement.findMany({
      where: {
        userId: input.userId,
        type: { in: [...FIGURES] as MeasurementType[] },
        source: "HEALTH_CONNECT",
        externalId: { startsWith: "stats:" },
        deletedAt: null,
        measuredAt: {
          gte: startOfLocalDayKey(fromKey, input.timezone),
          lt: startOfLocalDayKey(shiftDateKey(today, 1), input.timezone),
        },
      },
      select: { type: true, value: true, externalId: true },
    }),
  ]);
  const byDay = new Map<string, Partial<Record<string, number>>>();
  for (const m of figures) {
    // The phone's own day, as the day total's id names it
    // (`stats:<identifier>:<YYYY-MM-DD>`), never re-derived from the instant.
    const key = m.externalId?.slice(-10);
    if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    const day = byDay.get(key) ?? {};
    day[m.type] = Math.round(m.value);
    byDay.set(key, day);
  }
  // A day whose screen time the person deleted is gone here too: its
  // categories and app names are served only beside a live day figure.
  return {
    days: rows
      .filter((row) => byDay.get(dateOnlyKey(row.day))?.SCREEN_TIME != null)
      .map((row) => {
        const key = dateOnlyKey(row.day);
        const fig = byDay.get(key) ?? {};
        return {
          day: key,
          partial: row.partial,
          totalMinutes: fig.SCREEN_TIME ?? null,
          eveningMinutes: fig.SCREEN_TIME_EVENING ?? null,
          unlocks: fig.PHONE_UNLOCKS ?? null,
          categories: categoriesOf(row.categories),
          apps: input.includeApps
            ? openApps(
                (row as { appsEncrypted?: Uint8Array | null }).appsEncrypted ??
                  null,
              )
            : null,
        };
      }),
  };
}
