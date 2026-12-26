/**
 * The rows of one phone's batch against what the account's other phones sent,
 * beside `sink.ts`: which day totals and hourly means it writes, by the rule
 * in `@/lib/health-connect/phone-figures`.
 */
import type {
  MeasurementType,
  Prisma,
  PrismaClient,
} from "@/generated/prisma/client";
import {
  otherPhones,
  settlePhoneFigures,
  type SettledFigures,
  type PhoneFigure,
  type SendingPhone,
  type ShownFigure,
} from "@/lib/health-connect/phone-figures";
import type {
  DayTotalRefusal,
  ReplacedTotal,
} from "@/lib/measurements/day-total-replaces";
import { classifyRangeRejection } from "@/lib/measurements/plausibility-gate";
import { withoutExcludedReadings } from "@/lib/sync-exclusions/filter";

import { HC_SOURCE, type RowOutcome } from "./pending";

/** One day's total on its way to its row. */
export interface DayTotal {
  dayKey: string;
  value: number;
  computedAt?: Date;
  /** The total this phone last sent for the day (`day-total-replaces.ts`). */
  replaces?: ReplacedTotal;
  /** Whose figure stands was decided before (`screen-time/write.ts`). */
  settled?: boolean;
}

/** What a day's row takes. */
export interface ReadTotal extends DayTotal {
  /** The day loses its figure. */
  emptied?: boolean;
}

/** The columns of a day's stored row the phones are weighed against. */
export interface StoredDayTotal {
  value: number;
  deletedAt: Date | null;
  statsComputedAt: Date | null;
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
   * phones (`phone-figures.ts`), or why the day keeps what it holds. A total
   * the server does not take (out of range, or kept out by the person) passes
   * through as sent and is refused below. `stored` is each day's row, a
   * tombstone included. The caller `keep`s the figures once it wrote the rows.
   */
  async settledDayTotals(
    tx: Prisma.TransactionClient,
    type: MeasurementType,
    days: readonly DayTotal[],
    measuredAt: readonly Date[],
    stored: ReadonlyArray<StoredDayTotal | undefined>,
  ): Promise<{
    days: Array<ReadTotal | { reason: DayTotalRefusal }>;
    keep: SettledFigures["keep"];
  }> {
    const out: Array<ReadTotal | { reason: DayTotalRefusal }> = [...days];
    if (days.every((d) => d.settled))
      return { days: out, keep: async () => {} };
    const { excluded } = await withoutExcludedReadings(
      tx,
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
    const shown = new Map<string, ShownFigure>();
    for (const i of taken) {
      const row = stored[i];
      if (!row) continue;
      shown.set(days[i]!.dayKey, {
        total: row.value,
        computedAt: row.statsComputedAt,
        live: row.deletedAt === null,
      });
    }
    const { figures, keep } = await settlePhoneFigures(
      tx,
      this.userId,
      this.phone,
      type,
      taken.map((i): PhoneFigure => ({ ...days[i]!, slot: days[i]!.dayKey })),
      shown,
    );
    taken.forEach((i, at) => {
      const { value, computedAt, refusal } = figures[at]!;
      const { dayKey, replaces } = days[i]!;
      out[i] = refusal
        ? { reason: refusal }
        : {
            dayKey,
            value,
            ...(computedAt && { computedAt }),
            // Found without a record, and no other phone counted one: the day
            // has no figure, rather than a figure of 0.
            emptied: value === 0 && replaces !== undefined,
          };
    });
    return { days: out, keep };
  }
}
