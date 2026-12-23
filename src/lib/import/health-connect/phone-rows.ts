/**
 * The rows of one phone's batch against what the account's other phones sent,
 * beside `sink.ts`: which day totals and hourly means it writes, by the rule
 * in `@/lib/health-connect/phone-figures`.
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import {
  otherPhones,
  settlePhoneFigures,
  type PhoneFigure,
  type SendingPhone,
} from "@/lib/health-connect/phone-figures";
import { classifyRangeRejection } from "@/lib/measurements/plausibility-gate";
import { withoutExcludedReadings } from "@/lib/sync-exclusions/filter";

import { HC_SOURCE, type RowOutcome } from "./pending";

/** One day's total on its way to its row. */
export interface DayTotal {
  dayKey: string;
  value: number;
  computedAt?: Date;
  /** Whose figure stands was decided before (`screen-time/write.ts`). */
  settled?: boolean;
}

export class PhoneRows {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly userId: string,
    private readonly phone: SendingPhone,
  ) {}

  /**
   * Of the hourly means whose hour is stored already, those this phone may
   * update: all of them on an account with one phone, none beside another.
   * Two means do not add up and neither is the larger truth, so the hour
   * stays as the first phone sent it.
   */
  async storedHours(
    indexes: number[],
    outcomes: RowOutcome[],
  ): Promise<number[]> {
    if (indexes.length === 0) return indexes;
    const others = await otherPhones(this.prisma, this.userId, this.phone);
    if (others.length === 0) return indexes;
    for (const i of indexes) {
      outcomes[i] = { status: "skipped", reason: "same_instant_exists" };
    }
    return [];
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
  ): Promise<Array<DayTotal | null>> {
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
      this.phone,
      type,
      taken.map((i): PhoneFigure => ({ ...days[i]!, slot: days[i]!.dayKey })),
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
