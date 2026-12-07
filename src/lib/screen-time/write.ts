/**
 * Screen-time days from the Android sync onto their rows.
 *
 * A day becomes three day-total measurements (SCREEN_TIME,
 * SCREEN_TIME_EVENING, PHONE_UNLOCKS, through the Health Connect day-total
 * write the step totals use, so the running day overwrites in place) and one
 * `ScreenTimeDay` row with what the minutes went to.
 *
 * App names are personal data. They are stored only while the phone's app
 * switch is on, sealed through the shared codec, and never logged; a day sent
 * with the switch off clears the app level on every day the account holds.
 */
import type {
  MeasurementType,
  Prisma,
  PrismaClient,
} from "@/generated/prisma/client";
import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import type { HealthConnectSink } from "@/lib/import/health-connect/sink";
import { dateOnlyKey, dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import type { HcItemStatus } from "@/lib/validations/health-connect-sync";
import type { HcScreenTimeDay } from "@/lib/validations/screen-time-sync";

/** The measurement each day figure lands as. */
const DAY_FIGURES = [
  ["SCREEN_TIME", (d: HcScreenTimeDay) => d.totalMinutes],
  ["SCREEN_TIME_EVENING", (d: HcScreenTimeDay) => d.eveningMinutes],
  ["PHONE_UNLOCKS", (d: HcScreenTimeDay) => d.unlocks],
] as const satisfies ReadonlyArray<
  readonly [MeasurementType, (d: HcScreenTimeDay) => number]
>;

export interface ScreenTimeDayResult {
  index: number;
  status: HcItemStatus;
  reason?: string;
}

export interface ScreenTimeWriteOutcome {
  results: ScreenTimeDayResult[];
  /** Measurements that changed, for the rollups. */
  touched: Array<{ type: MeasurementType; measuredAt: Date }>;
}

/** The categories with minutes, in a stable order. */
function categoryMinutes(
  categories: HcScreenTimeDay["categories"],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const key of Object.keys(categories).sort()) {
    const minutes = categories[key as keyof typeof categories];
    if (minutes && minutes > 0) out[key] = minutes;
  }
  return out;
}

/** The app level of a day, sealed. */
function sealApps(day: HcScreenTimeDay): Uint8Array<ArrayBuffer> {
  const apps = [...(day.apps ?? [])]
    .sort((a, b) => b.minutes - a.minutes)
    .map((a) => ({
      package: a.package,
      label: a.label ?? null,
      category: a.category,
      minutes: a.minutes,
    }));
  return encryptToBytes(JSON.stringify(apps));
}

export async function writeScreenTimeDays(
  prisma: PrismaClient,
  sink: HealthConnectSink,
  input: { userId: string; timezone: string },
  days: ReadonlyArray<{ index: number; day: HcScreenTimeDay }>,
): Promise<ScreenTimeWriteOutcome> {
  const results: ScreenTimeDayResult[] = [];
  const touched: ScreenTimeWriteOutcome["touched"] = [];
  if (days.length === 0) return { results, touched };

  // App names are stored only when every day of the batch says the switch
  // is on. One day saying off (a backlog sent across the toggle) clears the
  // app level on every day and seals nothing, so a later day in the same
  // batch cannot bring the names back.
  const appsAllowed = days.every((d) => d.day.appLevel);
  // The switch as this send states it, for a later restore.
  await prisma.user.update({
    where: { id: input.userId },
    data: { screenTimeAppLevel: appsAllowed },
  });
  if (!appsAllowed) {
    await prisma.screenTimeDay.updateMany({
      where: { userId: input.userId, appsEncrypted: { not: null } },
      data: { appsEncrypted: null },
    });
  }

  const existing = new Map(
    (
      await prisma.screenTimeDay.findMany({
        where: {
          userId: input.userId,
          day: { in: days.map((d) => dayKeyAsUtcMidnight(d.day.day)) },
        },
        select: { day: true, computedAt: true, partial: true },
      })
    ).map((row) => [dateOnlyKey(row.day), row]),
  );

  // A day computed before the stored one is stale as a whole: none of its
  // figures overwrite the newer ones.
  // A computation dated more than a day ahead is a wrong phone clock; taken,
  // it would hold the day against every correct send after it.
  const latest = Date.now() + 86_400_000;
  const fresh: Array<{ index: number; day: HcScreenTimeDay }> = [];
  for (const d of days) {
    const prior = existing.get(d.day.day);
    if (Date.parse(d.day.computedAt) > latest) {
      results.push({
        index: d.index,
        status: "skipped",
        reason: "out_of_range",
      });
    } else if (prior && prior.computedAt > new Date(d.day.computedAt)) {
      results.push({ index: d.index, status: "skipped", reason: "stale" });
    } else {
      fresh.push(d);
    }
  }

  const figureStatus = new Map<number, HcItemStatus[]>();
  for (const [type, pick] of DAY_FIGURES) {
    const { outcomes, measuredAt } = await sink.writeDayTotals(
      type,
      fresh.map((d) => ({
        dayKey: d.day.day,
        value: pick(d.day),
        computedAt: new Date(d.day.computedAt),
      })),
      input.timezone,
    );
    fresh.forEach((d, i) => {
      const o = outcomes[i]!;
      const list = figureStatus.get(d.index) ?? [];
      list.push(o.status);
      figureStatus.set(d.index, list);
      if (o.status === "inserted" || o.status === "updated") {
        touched.push({ type, measuredAt: measuredAt[i]! });
      }
    });
  }

  for (const d of fresh) {
    const day = dayKeyAsUtcMidnight(d.day.day);
    const prior = existing.get(d.day.day);
    const data = {
      partial: d.day.partial,
      computedAt: new Date(d.day.computedAt),
      categories: categoryMinutes(d.day.categories) as Prisma.InputJsonValue,
      appsEncrypted: appsAllowed && d.day.appLevel ? sealApps(d.day) : null,
    };
    await prisma.screenTimeDay.upsert({
      where: { userId_day: { userId: input.userId, day } },
      create: { userId: input.userId, day, ...data },
      update: data,
    });
    const figures = figureStatus.get(d.index) ?? [];
    // A new day row is `inserted` even when its three figures were already
    // stored: what the day's minutes went to is new.
    const status: HcItemStatus = !prior
      ? "inserted"
      : figures.some((s) => s === "inserted" || s === "updated") ||
          prior.computedAt.getTime() !== data.computedAt.getTime() ||
          prior.partial !== data.partial
        ? "updated"
        : "unchanged";
    results.push({ index: d.index, status });
  }
  return { results, touched };
}
