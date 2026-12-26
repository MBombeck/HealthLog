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
 * with the switch off clears the app level on every day but another phone's.
 *
 * Of several phones on the account the one with the most screen time that
 * day has it, all of it: the three figures, the categories and the apps stay
 * one phone's (`@/lib/health-connect/phone-figures`).
 *
 * The day row follows the day's SCREEN_TIME figure through the person's sync
 * exclusions: a day whose screen time is kept out gets no row, so neither its
 * categories nor its app names are stored. The other two figures follow
 * their own rules in the sink.
 */
import type {
  MeasurementType,
  Prisma,
  PrismaClient,
} from "@/generated/prisma/client";
import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import {
  otherPhones,
  settlePhoneFigures,
  type SendingPhone,
} from "@/lib/health-connect/phone-figures";
import { HC_DEVICE_BUNDLE_ID } from "@/lib/health-connect/pairing";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import {
  refusedRowsOf,
  type RefusedRows,
} from "@/lib/import/health-connect/pending";
import type { HealthConnectSink } from "@/lib/import/health-connect/sink";
import { computedLater, sentComputedAt } from "@/lib/measurements/computed-at";
import { canonicalDailyTimestamp } from "@/lib/measurements/consolidation-tz";
import { UNWRITABLE_REASON } from "@/lib/prisma-errors";
import { storedOrRefused } from "@/lib/stored-or-refused";
import {
  SYNC_EXCLUDED_REASON,
  SYNC_EXCLUSION_COMPANIONS,
  withoutExcludedReadings,
} from "@/lib/sync-exclusions/filter";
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
  refusedRows?: RefusedRows;
}

export interface ScreenTimeWriteOutcome {
  results: ScreenTimeDayResult[];
  /** Measurements that changed, for the rollups. */
  touched: Array<{ type: MeasurementType; measuredAt: Date }>;
}

/** The figure the day row follows through the sync exclusions. */
const [LEAD] = SYNC_EXCLUSION_COMPANIONS.screenTimeDay;

/**
 * One entry per day: a day sent twice in one batch keeps its newest
 * computation (the later one on a tie); the others are stale.
 */
function newestPerDay(
  days: ReadonlyArray<{ index: number; day: HcScreenTimeDay }>,
): {
  kept: Array<{ index: number; day: HcScreenTimeDay }>;
  stale: number[];
} {
  const best = new Map<string, { index: number; day: HcScreenTimeDay }>();
  const stale: number[] = [];
  for (const d of days) {
    const held = best.get(d.day.day);
    if (!held) {
      best.set(d.day.day, d);
    } else if (
      Date.parse(d.day.computedAt) >= Date.parse(held.day.computedAt)
    ) {
      stale.push(held.index);
      best.set(d.day.day, d);
    } else {
      stale.push(d.index);
    }
  }
  return { kept: days.filter((d) => best.get(d.day.day) === d), stale };
}

/**
 * Keep the switch as this phone states it, and while it is off take the app
 * names off its days. An earlier install of the app on the same phone has no
 * switch of its own any more and takes this one. `User.screenTimeAppLevel`
 * holds a restore back while any phone of the account has its switch off.
 */
async function applyAppSwitch(
  prisma: Prisma.TransactionClient,
  userId: string,
  phone: SendingPhone,
  appsAllowed: boolean,
): Promise<void> {
  const others = await otherPhones(prisma, userId, phone);
  await prisma.device.updateMany({
    where: { userId, bundleId: HC_DEVICE_BUNDLE_ID, id: { notIn: others } },
    data: { screenTimeAppLevel: appsAllowed },
  });
  const off = await prisma.device.count({
    where: { userId, screenTimeAppLevel: false },
  });
  await prisma.user.update({
    where: { id: userId },
    data: { screenTimeAppLevel: off === 0 },
  });
  if (!appsAllowed) await clearPhoneApps(prisma, userId, others);
}

/**
 * Take the app names off every day but those of the phones in `keep`. A day
 * that names no phone, or one that is gone, loses them too.
 */
export function clearPhoneApps(
  prisma: Pick<PrismaClient, "screenTimeDay">,
  userId: string,
  keep: readonly string[],
) {
  return prisma.screenTimeDay.updateMany({
    where: {
      userId,
      appsEncrypted: { not: null },
      OR: [{ deviceId: null }, { deviceId: { notIn: [...keep] } }],
    },
    data: { appsEncrypted: null },
  });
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

/**
 * Whose day it is, its figures and its row are one transaction under the
 * account's measurement lock, as every total a phone counted
 * (`@/lib/health-connect/phone-figures`).
 */
export function writeScreenTimeDays(
  prisma: PrismaClient,
  sink: HealthConnectSink,
  input: { userId: string; timezone: string; phone: SendingPhone },
  sent: ReadonlyArray<{ index: number; day: HcScreenTimeDay }>,
): Promise<ScreenTimeWriteOutcome> {
  if (sent.length === 0) return Promise.resolve({ results: [], touched: [] });
  return underMeasurementLock(prisma, input.userId, (tx) =>
    writeDays(tx, sink, input, sent),
  );
}

async function writeDays(
  tx: Prisma.TransactionClient,
  sink: HealthConnectSink,
  input: { userId: string; timezone: string; phone: SendingPhone },
  sent: ReadonlyArray<{ index: number; day: HcScreenTimeDay }>,
): Promise<ScreenTimeWriteOutcome> {
  const results: ScreenTimeDayResult[] = [];
  const touched: ScreenTimeWriteOutcome["touched"] = [];
  const { kept: days, stale } = newestPerDay(sent);
  for (const index of stale) {
    results.push({ index, status: "skipped", reason: "stale" });
  }

  // App names are stored only when every day of the batch says the switch
  // is on. One day saying off (a backlog sent across the toggle) clears the
  // app level on every day and seals nothing, so a later day in the same
  // batch cannot bring the names back.
  const appsAllowed = days.every((d) => d.day.appLevel);
  const { deviceId } = input.phone;
  await applyAppSwitch(tx, input.userId, input.phone, appsAllowed);

  const existing = new Map(
    (
      await tx.screenTimeDay.findMany({
        where: {
          userId: input.userId,
          day: { in: days.map((d) => dayKeyAsUtcMidnight(d.day.day)) },
        },
        select: {
          day: true,
          computedAt: true,
          partial: true,
          deviceId: true,
        },
      })
    ).map((row) => [dateOnlyKey(row.day), row]),
  );

  // A day this phone computed before the stored one is stale as a whole:
  // none of its figures overwrite the newer ones.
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
    } else if (
      prior &&
      (prior.deviceId ?? deviceId) === deviceId &&
      computedLater(prior.computedAt, sentComputedAt(d.day.computedAt))
    ) {
      results.push({ index: d.index, status: "skipped", reason: "stale" });
    } else {
      fresh.push(d);
    }
  }

  // Days whose screen time the person keeps out get no row.
  const { excluded } = await withoutExcludedReadings(tx, fresh, (d) => ({
    userId: input.userId,
    source: "HEALTH_CONNECT",
    type: LEAD,
    measuredAt: canonicalDailyTimestamp(d.day.day, input.timezone),
  }));
  const keptOut = new Set(fresh.filter((_, i) => excluded.has(i)));

  // Whose day it is, by the day's minutes. A day another phone leads keeps
  // everything it holds. The phone whose day it is corrects it even below the
  // other's minutes: what those went to is not kept, so the day changes hands
  // only when the other phone sends it again. A kept-out day has no minutes to weigh; its other figures are
  // weighed one by one in the sink.
  const weighed = fresh.filter((d) => !keptOut.has(d));
  const { figures, keep } = await settlePhoneFigures(
    tx,
    input.userId,
    input.phone,
    LEAD,
    weighed.map((d) => ({
      slot: d.day.day,
      value: d.day.totalMinutes,
      computedAt: sentComputedAt(d.day.computedAt),
    })),
  );
  const newest = new Map<number, Date>();
  const taken = fresh.filter((d) => {
    const at = weighed.indexOf(d);
    if (at < 0) return true;
    const { refusal, others, computedAt } = figures[at]!;
    const own = existing.get(d.day.day)?.deviceId === deviceId;
    if (refusal) {
      results.push({ index: d.index, status: "skipped", reason: refusal });
      return false;
    }
    if (!own && others !== null && others > d.day.totalMinutes) {
      results.push({ index: d.index, status: "unchanged" });
      return false;
    }
    if (computedAt) newest.set(d.index, computedAt);
    return true;
  });

  // The day rows come before the figures, so a day whose row the database
  // refuses leaves none of its figures behind either.
  const refusedDays = await refusedDayRows(
    tx,
    { userId: input.userId, deviceId, appsAllowed },
    taken.filter((d) => !keptOut.has(d)).map((d) => d.day),
  );
  const written = taken.filter((d) => !refusedDays.has(d.day.day));
  for (const { index, day } of taken) {
    if (!refusedDays.has(day.day)) continue;
    results.push({ index, status: "skipped", reason: UNWRITABLE_REASON });
  }

  const figureStatus = new Map<number, HcItemStatus[]>();
  const refusedReasons = new Map<number, string[]>();
  const unwritable = new Set(refusedDays);
  for (const [type, pick] of DAY_FIGURES) {
    const { outcomes, measuredAt } = await sink.writeDayTotals(
      type,
      written.map((d) => ({
        dayKey: d.day.day,
        value: pick(d.day),
        computedAt: newest.get(d.index) ?? sentComputedAt(d.day.computedAt),
        settled: !keptOut.has(d),
      })),
      input.timezone,
      tx,
    );
    written.forEach((d, i) => {
      const o = outcomes[i]!;
      const list = figureStatus.get(d.index) ?? [];
      list.push(o.status);
      figureStatus.set(d.index, list);
      if (o.status === "skipped") {
        const reasons = refusedReasons.get(d.index) ?? [];
        refusedReasons.set(d.index, [...reasons, o.reason]);
        if (type === LEAD && o.reason === UNWRITABLE_REASON) {
          unwritable.add(d.day.day);
        }
      }
      if (o.status === "inserted" || o.status === "updated") {
        touched.push({ type, measuredAt: measuredAt[i]! });
      }
    });
  }

  await keep(unwritable);

  for (const d of written) {
    const refused = refusedRowsOf(refusedReasons.get(d.index) ?? []);
    if (keptOut.has(d)) {
      const figures = figureStatus.get(d.index) ?? [];
      results.push(
        figures.includes("inserted")
          ? { index: d.index, status: "inserted", ...refused }
          : figures.includes("updated")
            ? { index: d.index, status: "updated", ...refused }
            : {
                index: d.index,
                status: "skipped",
                reason: SYNC_EXCLUDED_REASON,
              },
      );
      continue;
    }
    const prior = existing.get(d.day.day);
    const figures = figureStatus.get(d.index) ?? [];
    // A new day row is `inserted` even when its three figures were already
    // stored: what the day's minutes went to is new.
    const status: HcItemStatus = !prior
      ? "inserted"
      : figures.some((s) => s === "inserted" || s === "updated") ||
          prior.computedAt.getTime() !==
            sentComputedAt(d.day.computedAt).getTime() ||
          prior.partial !== d.day.partial
        ? "updated"
        : "unchanged";
    results.push({ index: d.index, status, ...refused });
  }
  return { results, touched };
}

/** Write the day rows. Answers the days whose row the database refused. */
async function refusedDayRows(
  tx: Prisma.TransactionClient,
  to: { userId: string; deviceId: string; appsAllowed: boolean },
  days: readonly HcScreenTimeDay[],
): Promise<Set<string>> {
  const refused = new Set<string>();
  const { userId, deviceId, appsAllowed } = to;
  for (const sent of days) {
    const day = dayKeyAsUtcMidnight(sent.day);
    const data = {
      partial: sent.partial,
      computedAt: sentComputedAt(sent.computedAt),
      categories: categoryMinutes(sent.categories) as Prisma.InputJsonValue,
      appsEncrypted: appsAllowed && sent.appLevel ? sealApps(sent) : null,
      deviceId,
    };
    const stored = await storedOrRefused(tx, async () => {
      await tx.screenTimeDay.upsert({
        where: { userId_day: { userId, day } },
        create: { userId, day, ...data },
        update: data,
      });
    });
    if (!stored) refused.add(sent.day);
  }
  return refused;
}
