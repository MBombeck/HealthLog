/**
 * Writes the vital signs `mapFhirVitalRecord` read out of clinical records
 * (#2175), as measurements of the source `CLINIC`.
 *
 * A record owns its rows by its identity, and the newest version of it is
 * what they say:
 *
 *   - sent again unchanged: nothing is written (`duplicate`);
 *   - corrected (another value, time or missing half): its rows are changed
 *     in place, keeping a note the person added, and a half it no longer
 *     states goes (`updated`). A version older than the stored one changes
 *     nothing;
 *   - withdrawn (entered in error, cancelled): its rows go (`removed`), as
 *     Apple Health's deletion, so a later valid version brings them back;
 *   - deleted by the person: it stays deleted, whatever arrives
 *     (`deleted_in_healthlog`, `tombstone-repost.ts`);
 *   - stated by another source as well: that row stays and this one is not
 *     written (`clinic-readings.ts`).
 *
 * All records of a call are written under the account's measurement lock in
 * one transaction, so a failure stores nothing and every one is sent again.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { getEvent } from "@/lib/logging/context";
import { describeError } from "@/lib/logging/describe-error";
import {
  CLINIC_SOURCE,
  findClinicTwins,
} from "@/lib/measurements/clinic-readings";
import type { StoredTwin } from "@/lib/measurements/same-reading";
import { fillProfileHeight } from "@/lib/profile/fill-height";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import {
  appleHealthDeletion,
  deletedInHealthLog,
  replacedCopyDeletion,
  REVIVED_ROW,
} from "@/lib/sync/tombstone-repost";
import { readingDayKey } from "@/lib/tz/reading-zone";
import { getUnitForType } from "@/lib/validations/measurement";

import type { FhirVitalMapping, MappedVitalRow } from "./map-vital";
import type { FhirVitalSkipReason } from "./types";

export type VitalStatus =
  | {
      status: "inserted" | "updated" | "duplicate" | "removed";
      /** The ids the record's readings are stored under. */
      externalIds?: string[];
    }
  | { status: "skipped"; reason: FhirVitalSkipReason }
  | { status: "failed"; reason: "write_failed" };

type Readings = Extract<FhirVitalMapping, { kind: "readings" }>;
type Withdrawn = Extract<FhirVitalMapping, { kind: "withdrawn" }>;
type Touched = Array<Pick<Held, "type" | "measuredAt">>;

const HELD = {
  id: true,
  type: true,
  value: true,
  measuredAt: true,
  externalId: true,
  externalSourceVersion: true,
  deletedAt: true,
  appleHealthDeletedAt: true,
} satisfies Prisma.MeasurementSelect;
type Held = Prisma.MeasurementGetPayload<{ select: typeof HELD }>;

/**
 * Readings of one type at one instant are one row by the table's key, and a
 * clinic writes several under one minute or one day. The later ones move on
 * by a millisecond each, which nothing shows; within this span a stored row
 * is at the instant its record names.
 */
const INSTANT_SPAN_MS = 1_000;

class Writer {
  readonly touched: Touched = [];
  private readonly held: Map<string, Held>;
  private readonly taken: Map<string, Held>;

  constructor(
    private readonly tx: Prisma.TransactionClient,
    private readonly userId: string,
    private readonly tz: string,
    held: Held[],
    near: Held[],
  ) {
    this.held = new Map(held.map((row) => [row.externalId!, row]));
    this.taken = new Map(near.map((row) => [instantKey(row), row]));
  }

  async write(
    record: Readings | Withdrawn,
    twin: StoredTwin | null,
  ): Promise<VitalStatus> {
    const held = record.externalIds.flatMap((id) => this.held.get(id) ?? []);
    if (held.some(deletedInHealthLog)) return DELETED;
    const live = held.filter((row) => row.deletedAt === null);
    if (isOlder(record.version, held)) return duplicate(live);
    if (record.kind === "withdrawn") {
      if (live.length === 0) return { status: "skipped", reason: "withdrawn" };
      // With the version, so an earlier one sent late does not undo it.
      await this.retire(live, {
        ...appleHealthDeletion(),
        ...(record.version ? { externalSourceVersion: record.version } : {}),
      });
      return { status: "removed" };
    }
    if (twin && twin.deletedAt === null) {
      await this.retire(live, replacedCopyDeletion());
      return duplicate([]);
    }
    if (twin && live.length === 0) return DELETED;
    return this.store(record, held, live);
  }

  private async store(
    record: Readings,
    held: Held[],
    live: Held[],
  ): Promise<VitalStatus> {
    const externalIds = record.rows.map((row) => row.externalId);
    const stored = (row: MappedVitalRow) =>
      held.find((h) => h.externalId === row.externalId);
    const dropped = live.filter((h) => !externalIds.includes(h.externalId!));
    if (
      dropped.length === 0 &&
      record.rows.every((row) => this.states(stored(row), row, record))
    ) {
      return { status: "duplicate", externalIds };
    }
    const at = this.freeInstant(record);
    if ("status" in at) return at;
    await this.retire(dropped, appleHealthDeletion());
    for (const row of record.rows) await this.put(stored(row), row, record, at);
    return { status: live.length > 0 ? "updated" : "inserted", externalIds };
  }

  /** The stored row already says what this version of the record does. */
  private states(
    held: Held | undefined,
    row: MappedVitalRow,
    { at, dayOnly }: Readings,
  ): boolean {
    if (!held || held.deletedAt !== null || held.value !== row.value) {
      return false;
    }
    if (dayOnly) {
      // A clinic's row carries no zone of its own.
      const day = (when: Date) => readingDayKey(when, null, this.tz);
      return day(held.measuredAt) === day(at);
    }
    const off = held.measuredAt.getTime() - at.getTime();
    return off >= 0 && off < INSTANT_SPAN_MS;
  }

  /**
   * The first free instant for all of the record's halves, or the answer when
   * another record already states the same there, or did until the person
   * deleted it.
   */
  private freeInstant(record: Readings): Date | VitalStatus {
    const own = new Set(record.rows.map((row) => row.externalId));
    for (let off = 0; off < INSTANT_SPAN_MS; off += 1) {
      const at = new Date(record.at.getTime() + off);
      const others = record.rows.map((row) => {
        const other = this.taken.get(
          instantKey({ type: row.type, measuredAt: at }),
        );
        return other && !own.has(other.externalId ?? "") ? other : null;
      });
      if (others.every((other) => other === null)) return at;
      if (others.every((o, i) => o?.value === record.rows[i]!.value)) {
        if (others.some((o) => deletedInHealthLog(o!))) return DELETED;
        if (others.every((o) => o!.deletedAt === null)) return duplicate([]);
      }
    }
    throw new Error("a thousand readings of one type at one instant");
  }

  private async put(
    held: Held | undefined,
    row: MappedVitalRow,
    record: Readings,
    measuredAt: Date,
  ): Promise<void> {
    const says = {
      value: row.value,
      measuredAt,
      externalSourceVersion: record.version,
    };
    const next = held
      ? await this.tx.measurement.update({
          where: { id: held.id },
          data: { ...says, ...REVIVED_ROW, syncVersion: { increment: 1 } },
          select: HELD,
        })
      : await this.tx.measurement.create({
          data: {
            ...says,
            userId: this.userId,
            type: row.type,
            unit: getUnitForType(row.type),
            source: CLINIC_SOURCE,
            externalId: row.externalId,
          },
          select: HELD,
        });
    if (held) {
      this.touched.push(held);
      this.taken.delete(instantKey(held));
    }
    this.remember(next);
    this.touched.push(next);
  }

  private async retire(
    rows: Held[],
    deletion: Pick<Held, "deletedAt" | "appleHealthDeletedAt"> &
      Partial<Pick<Held, "externalSourceVersion">>,
  ): Promise<void> {
    if (rows.length === 0) return;
    await this.tx.measurement.updateMany({
      where: { id: { in: rows.map((row) => row.id) } },
      data: { ...deletion, syncVersion: { increment: 1 } },
    });
    for (const row of rows) {
      this.touched.push(row);
      this.remember({ ...row, ...deletion });
    }
  }

  private remember(row: Held): void {
    this.held.set(row.externalId!, row);
    this.taken.set(instantKey(row), row);
  }
}

const DELETED: VitalStatus = {
  status: "skipped",
  reason: "deleted_in_healthlog",
};

function duplicate(rows: Held[]): VitalStatus {
  return rows.length > 0
    ? { status: "duplicate", externalIds: rows.map((row) => row.externalId!) }
    : { status: "duplicate" };
}

function instantKey(row: Pick<Held, "type" | "measuredAt">): string {
  return `${row.type}|${row.measuredAt.getTime()}`;
}

/** A row of the record was written from a later version of it. */
function isOlder(version: string | null, held: Held[]): boolean {
  return held.some(
    (row) =>
      version !== null &&
      row.externalSourceVersion !== null &&
      version < row.externalSourceVersion,
  );
}

/** Each record's status, in input order; a skip is passed through. */
export async function writeClinicVitals(input: {
  userId: string;
  tz: string;
  records: readonly FhirVitalMapping[];
}): Promise<VitalStatus[]> {
  const { userId, tz, records } = input;
  const statuses: VitalStatus[] = new Array(records.length);
  const writes: Array<{ index: number; record: Readings | Withdrawn }> = [];
  const heights: Array<{ index: number; heightCm: number; at: Date }> = [];
  records.forEach((record, index) => {
    if (record.kind === "skip") {
      statuses[index] = { status: "skipped", reason: record.reason };
    } else if (record.kind === "height") heights.push({ index, ...record });
    else writes.push({ index, record });
  });
  const height = await fillProfileHeight(userId, heights);
  heights.forEach(({ index }, i) => {
    const outcome = height[i]!;
    statuses[index] =
      outcome === "inserted"
        ? { status: "inserted" }
        : outcome === "unchanged"
          ? { status: "duplicate" }
          : { status: "skipped", reason: outcome };
  });
  if (writes.length === 0) return statuses;

  // Two versions of one record in one call: the older one first, and a
  // withdrawal without a version last.
  const order = ({ record }: { record: Readings | Withdrawn }) =>
    record.version ?? (record.kind === "withdrawn" ? "~" : "");
  writes.sort((a, b) =>
    order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0,
  );
  let touched: Touched;
  try {
    touched = await underMeasurementLock(prisma, userId, async (tx) => {
      const done = await writeAll(tx, userId, tz, writes);
      done.statuses.forEach((status, i) => {
        statuses[writes[i]!.index] = status;
      });
      return done.touched;
    });
  } catch (err) {
    getEvent()?.addWarning(
      `clinic vitals: ${writes.length} records not written: ${describeError(err)}`,
    );
    for (const { index } of writes) {
      statuses[index] = { status: "failed", reason: "write_failed" };
    }
    return statuses;
  }
  await afterMeasurementMutation(userId, touched, {
    source: "sync",
    label: "clinic-vitals",
  });
  return statuses;
}

async function writeAll(
  tx: Prisma.TransactionClient,
  userId: string,
  tz: string,
  writes: ReadonlyArray<{ record: Readings | Withdrawn }>,
): Promise<{ statuses: VitalStatus[]; touched: Touched }> {
  const readings = writes.flatMap(({ record }, write) =>
    record.kind === "readings"
      ? record.rows.map((row) => ({
          ...row,
          write,
          measuredAt: record.at,
          dayOnly: record.dayOnly,
        }))
      : [],
  );
  const held = await tx.measurement.findMany({
    where: {
      userId,
      source: CLINIC_SOURCE,
      externalId: { in: writes.flatMap(({ record }) => record.externalIds) },
    },
    select: HELD,
  });
  const times = readings.map((r) => r.measuredAt.getTime());
  const near =
    times.length === 0
      ? []
      : await tx.measurement.findMany({
          where: {
            userId,
            source: CLINIC_SOURCE,
            measuredAt: {
              gte: new Date(Math.min(...times)),
              lt: new Date(Math.max(...times) + INSTANT_SPAN_MS),
            },
          },
          select: HELD,
        });
  // The halves of a blood pressure have a twin together or not at all.
  const twins = new Map<number, StoredTwin>();
  const found = await findClinicTwins(tx, userId, readings, tz, {
    deletedByPerson: true,
  });
  for (const [i, twin] of found) twins.set(readings[i]!.write, twin);

  const writer = new Writer(tx, userId, tz, held, near);
  const statuses: VitalStatus[] = [];
  for (const [i, { record }] of writes.entries()) {
    statuses.push(await writer.write(record, twins.get(i) ?? null));
  }
  return { statuses, touched: writer.touched };
}
