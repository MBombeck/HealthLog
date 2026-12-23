/**
 * The rows of one phone's batch against what the account's other phones sent,
 * beside `sink.ts`: which day totals and hourly means it writes, by the rule
 * in `@/lib/health-connect/phone-figures`.
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import {
  hasOtherPhone,
  keepPhoneFigures,
  settlePhoneFigures,
  slotsOfOtherPhones,
  writtenBeforePairing,
  type PhoneFigure,
  type SendingPhone,
  type StoredFigure,
} from "@/lib/health-connect/phone-figures";
import { classifyRangeRejection } from "@/lib/measurements/plausibility-gate";
import { withoutExcludedReadings } from "@/lib/sync-exclusions/filter";

import { hcDailyStatsExternalId } from "./mapper";
import { HC_SOURCE, type PendingRow, type RowOutcome } from "./pending";

/** One day's total on its way to its row. */
export interface DayTotal {
  dayKey: string;
  value: number;
  computedAt?: Date;
  /** Whose figure stands was decided before (`screen-time/write.ts`). */
  settled?: boolean;
}

/** The day or hour a `stats:<identifier>:<slot>` id names. */
function slotOf(externalId: string): string {
  return externalId.slice(externalId.lastIndexOf(":") + 1);
}

/** The shown total of each day, live rows only, by day key. */
export async function storedDayTotals(
  prisma: PrismaClient,
  userId: string,
  type: MeasurementType,
  dayKeys: readonly string[],
): Promise<Map<string, StoredFigure>> {
  const rows = await prisma.measurement.findMany({
    where: {
      userId,
      type,
      source: HC_SOURCE,
      externalId: { in: dayKeys.map((d) => hcDailyStatsExternalId(type, d)) },
      deletedAt: null,
    },
    select: { externalId: true, value: true, updatedAt: true },
  });
  return new Map(rows.map((row) => [slotOf(row.externalId!), row]));
}

export class PhoneRows {
  private otherPhone: Promise<boolean> | undefined;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly userId: string,
    readonly phone: SendingPhone,
  ) {}

  /** Whether another phone is paired beside this one, asked once. */
  private async besideAnotherPhone(): Promise<boolean> {
    this.otherPhone ??= hasOtherPhone(this.prisma, this.userId, this.phone);
    return this.otherPhone;
  }

  /**
   * An hourly mean another phone already sent stays: means do not add up and
   * have no larger one, so the first phone keeps the hour.
   */
  async withoutOtherPhonesHours(
    rows: readonly PendingRow[],
    indexes: number[],
    outcomes: RowOutcome[],
  ): Promise<number[]> {
    const { phone } = this;
    if (indexes.length === 0) return indexes;
    const stored = await this.prisma.measurement.findMany({
      where: {
        userId: this.userId,
        source: HC_SOURCE,
        type: { in: [...new Set(indexes.map((i) => rows[i]!.type))] },
        externalId: { in: indexes.map((i) => rows[i]!.externalId) },
        deletedAt: null,
      },
      select: { type: true, externalId: true, updatedAt: true },
    });
    const theirs = new Set(
      stored
        .filter((row) => writtenBeforePairing(row, phone))
        .map((row) => `${row.type}|${row.externalId}`),
    );
    for (const type of new Set(indexes.map((i) => rows[i]!.type))) {
      const ofType = indexes.filter((i) => rows[i]!.type === type);
      const slots = await slotsOfOtherPhones(
        this.prisma,
        this.userId,
        phone,
        type,
        ofType.map((i) => slotOf(rows[i]!.externalId)),
      );
      for (const i of ofType) {
        const { externalId } = rows[i]!;
        if (slots.has(slotOf(externalId))) theirs.add(`${type}|${externalId}`);
      }
    }
    return indexes.filter((i) => {
      const other = theirs.has(`${rows[i]!.type}|${rows[i]!.externalId}`);
      if (other) {
        outcomes[i] = { status: "skipped", reason: "same_instant_exists" };
      }
      return !other;
    });
  }

  /**
   * Remember the hours this phone answered, while a second phone could send
   * the same ones. An account with one phone keeps no second row per hour of
   * its history: a phone paired later finds those hours written before it.
   */
  async keepHours(
    rows: readonly PendingRow[],
    indexes: readonly number[],
    outcomes: readonly RowOutcome[],
  ): Promise<void> {
    const { phone } = this;
    const mine = indexes.filter((i) => outcomes[i]?.status !== "skipped");
    if (mine.length === 0) return;
    if (!(await this.besideAnotherPhone())) return;
    for (const type of new Set(mine.map((i) => rows[i]!.type))) {
      await keepPhoneFigures(
        this.prisma,
        this.userId,
        phone,
        type,
        mine
          .filter((i) => rows[i]!.type === type)
          .map((i) => ({
            slot: slotOf(rows[i]!.externalId),
            value: rows[i]!.value,
          })),
      );
    }
  }

  /**
   * Of a phone's day totals, what each day reads over all the account's
   * phones (`phone-figures.ts`), null for a total this phone computed before
   * the one it sent last. A total the server does not take (out of range, or
   * kept out by the person) passes through as sent and is refused below.
   */
  async settledDayTotals(
    type: MeasurementType,
    days: readonly DayTotal[],
    measuredAt: readonly Date[],
    existing: ReadonlyArray<
      StoredFigure & { externalId: string | null; deletedAt: Date | null }
    >,
  ): Promise<Array<DayTotal | null>> {
    const { phone } = this;
    const out: Array<DayTotal | null> = [...days];
    if (days.every((d) => d.settled)) return out;
    const { excluded } = await withoutExcludedReadings(
      this.prisma,
      measuredAt,
      (at) => ({
        userId: this.userId,
        source: HC_SOURCE,
        type,
        measuredAt: at,
      }),
    );
    const taken = days.flatMap((d, i) =>
      d.settled || excluded.has(i) || classifyRangeRejection(type, d.value)
        ? []
        : [i],
    );
    const settled = await settlePhoneFigures(
      this.prisma,
      this.userId,
      phone,
      type,
      taken.map((i): PhoneFigure => ({ ...days[i]!, slot: days[i]!.dayKey })),
      new Map(
        existing
          .filter((row) => row.deletedAt === null)
          .map((row) => [slotOf(row.externalId!), row]),
      ),
    );
    taken.forEach((i, at) => {
      const { value, computedAt, stale } = settled[at]!;
      out[i] = stale
        ? null
        : { dayKey: days[i]!.dayKey, value, ...(computedAt && { computedAt }) };
    });
    return out;
  }
}
