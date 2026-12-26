/**
 * Health Connect day totals onto their `stats:<id>:<day>` rows, beside the
 * sink (`sink.ts`), all of one call in the caller's transaction: what the
 * account's phones counted, the comparison with the stored total and the
 * write belong to one moment, or two phones, a phone and a wipe, would each
 * decide on what the other is about to change. The caller holds the account's
 * measurement lock.
 */
import type { MeasurementType, Prisma } from "@/generated/prisma/client";
import { takeBackDayTotal } from "@/lib/health-connect/emptied-days";
import {
  confirmComputedAt,
  type ConfirmedTotal,
} from "@/lib/measurements/confirm-computed-at";
import { valuesMatch } from "@/lib/measurements/cross-source-merge";
import {
  classifyRangeRejection,
  recordRangeRejections,
  type MeasurementRangeRejection,
} from "@/lib/measurements/plausibility-gate";
import {
  MeasurementReconciliationError,
  type ExternalMeasurementWrite,
  type MeasurementReconciliationVerdict,
} from "@/lib/measurements/reconcile-contract";
import { reconcileExternalMeasurements } from "@/lib/measurements/reconcile-external-measurement";
import { UNWRITABLE_REASON } from "@/lib/prisma-errors";
import { SYNC_EXCLUDED_REASON } from "@/lib/sync-exclusions/filter";
import type { RecordWriteOrigin } from "@/lib/sync/tombstone-repost";

import { hcDailyStatsExternalId, hcUnit } from "./mapper";
import { HC_SOURCE, type RowOutcome } from "./pending";
import type { DayTotal, PhoneRows, ReadTotal } from "./phone-rows";
import { noteRefusedValues } from "./refused-values";

/** Who writes: the account, on whose word, and from which phone if any. */
export interface DayTotalWriter {
  userId: string;
  origin: RecordWriteOrigin;
  phoneRows: PhoneRows | null;
}

/** One outcome per total, index-aligned; `measuredAt` is each day's instant. */
export async function writeDayTotalRows(
  tx: Prisma.TransactionClient,
  writer: DayTotalWriter,
  type: MeasurementType,
  sent: readonly DayTotal[],
  measuredAt: readonly Date[],
): Promise<RowOutcome[]> {
  const { userId, phoneRows } = writer;
  const outcomes: RowOutcome[] = new Array(sent.length);
  const ids = sent.map((d) => hcDailyStatsExternalId(type, d.dayKey));
  const rows = await tx.measurement.findMany({
    where: { userId, type, source: HC_SOURCE, externalId: { in: ids } },
    select: {
      id: true,
      externalId: true,
      value: true,
      deletedAt: true,
      statsComputedAt: true,
    },
  });
  const byId = new Map(rows.map((row) => [row.externalId, row]));
  const existing = ids.map((id) => byId.get(id));
  // Of one phone the day reads what it sent; of several, their largest.
  const settled = await phoneRows?.settledDayTotals(
    tx,
    type,
    sent,
    measuredAt,
    existing,
  );
  const days: Array<ReadTotal | { reason: string }> = settled?.days ?? [
    ...sent,
  ];

  const confirmed: ConfirmedTotal[] = [];
  const writes: ExternalMeasurementWrite[] = [];
  const writeIndex: number[] = [];
  const refused: MeasurementRangeRejection[] = [];
  const refusedValues: Array<{ type: string; value: number }> = [];
  for (let i = 0; i < days.length; i++) {
    const day = days[i]!;
    if ("reason" in day) {
      outcomes[i] = { status: "skipped", reason: day.reason };
      continue;
    }
    const { value, computedAt } = day;
    const rejection = classifyRangeRejection(type, value);
    if (rejection) {
      refused.push(rejection);
      refusedValues.push({ type, value });
      outcomes[i] = { status: "skipped", reason: "out_of_range" };
      continue;
    }
    if (day.emptied) {
      const row = { userId, type, externalId: ids[i]! };
      outcomes[i] = await takeBackDayTotal(tx, row, computedAt);
      continue;
    }
    const prior = existing[i];
    // An export may have been written before the day was over: what a phone
    // counted, it only raises.
    if (
      !phoneRows &&
      prior?.deletedAt === null &&
      prior.statsComputedAt !== null &&
      value < prior.value
    ) {
      outcomes[i] = { status: "unchanged" };
      continue;
    }
    if (prior && prior.deletedAt === null && valuesMatch(prior.value, value)) {
      outcomes[i] = { status: "unchanged" };
      const { id, statsComputedAt: stored } = prior;
      confirmed.push({ id, value: prior.value, stored, sent: computedAt });
      continue;
    }
    writes.push({
      userId,
      type,
      value,
      unit: hcUnit(type),
      source: HC_SOURCE,
      measuredAt: measuredAt[i]!,
      externalId: ids[i]!,
      externalSourceVersion: null,
      sleepStage: null,
      deviceType: null,
      ...(computedAt ? { statsComputedAt: computedAt } : {}),
    });
    writeIndex.push(i);
  }
  recordRangeRejections(HC_SOURCE, refused);
  noteRefusedValues(refusedValues);
  await confirmComputedAt(tx, userId, confirmed);
  // Whether a phone may lower the day is settled above, against its own
  // figure; the row takes what the phones read together.
  const verdicts = await reconcileExternalMeasurements(tx, writes, {
    exactExternalMatch: "update",
    origin: writer.origin,
  });
  verdicts.forEach((verdict, at) => {
    outcomes[writeIndex[at]!] = outcomeOf(verdict);
  });
  await settled?.keep(
    new Set(
      sent.flatMap((d, i) => (isUnwritable(outcomes[i]) ? d.dayKey : [])),
    ),
  );
  return outcomes;
}

const isUnwritable = (o: RowOutcome | undefined) =>
  o?.status === "skipped" && o.reason === UNWRITABLE_REASON;

/**
 * A row the database refuses is answered by itself, the savepoint it was
 * written under rolled back. Any other failure may pass, so it ends the call:
 * a phone sends the batch again, and the file import counts its rows.
 */
function outcomeOf(verdict: MeasurementReconciliationVerdict): RowOutcome {
  switch (verdict.status) {
    case "duplicate":
      return verdict.stale
        ? { status: "skipped", reason: "stale" }
        : { status: "unchanged" };
    case "excluded":
      return { status: "skipped", reason: SYNC_EXCLUDED_REASON };
    case "rejected_range":
      return { status: "skipped", reason: "out_of_range" };
    case "failed":
      if (verdict.error.kind === "refused") {
        return { status: "skipped", reason: UNWRITABLE_REASON };
      }
      throw new MeasurementReconciliationError(verdict);
    case "inserted":
      return { status: "inserted" };
    default:
      return { status: "updated" };
  }
}
