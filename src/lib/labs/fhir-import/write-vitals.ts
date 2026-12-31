/**
 * Writes the vital signs `mapFhirVitalRecord` read out of clinical records
 * (#2175), as measurements of the source `CLINIC`.
 *
 * Every record has rows of its own under its own identity, whatever any other
 * record or source states. Nothing here compares readings: which one counts
 * for a day is decided where the day is read, by the source order
 * (`source-priority.ts`), as for every other source. And the newest version
 * of a record is what its rows say:
 *
 *   - sent again unchanged: nothing is written (`duplicate`), whatever the
 *     person has changed on the rows since;
 *   - corrected (another value or time): its rows are changed in place
 *     (`updated`). A note the person added stays, and so does a time they
 *     set. A version older than the stored one changes nothing;
 *   - withdrawn (entered in error, cancelled): its rows go (`removed`), as
 *     Apple Health's deletion, so a later valid version brings them back;
 *   - deleted by the person: it stays deleted, whatever arrives
 *     (`deleted_in_healthlog`, `tombstone-repost.ts`).
 *
 * A blood pressure is one record in two rows, written, moved and taken back
 * together. A version that states one half of a stored pair is refused.
 *
 * All records of a call are written under the account's measurement lock in
 * one transaction, so a failure stores nothing and every one is sent again.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { getEvent } from "@/lib/logging/context";
import { describeError } from "@/lib/logging/describe-error";
import { CLINIC_SOURCE } from "@/lib/measurements/sources";
import { fillProfileHeight } from "@/lib/profile/fill-height";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import {
  appleHealthDeletion,
  deletedInHealthLog,
  REVIVED_ROW,
} from "@/lib/sync/tombstone-repost";
import { getUnitForType } from "@/lib/validations/measurement";

import type { FhirVitalMapping } from "./map-vital";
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
  measuredAt: true,
  externalId: true,
  externalSourceVersion: true,
  deletedAt: true,
  appleHealthDeletedAt: true,
} satisfies Prisma.MeasurementSelect;
type Held = Prisma.MeasurementGetPayload<{ select: typeof HELD }>;

/**
 * What the record said when its row was written, kept in the row's
 * `externalSourceVersion`: `<version>|<time>|<value>|<instant>`. The row
 * cannot say it, since the person may have moved it. `version` is when the
 * source wrote it, empty when it does not say; `time` is the record's own;
 * `instant` is where the row was put, so a row elsewhere was moved by the
 * person.
 */
function stampOf(
  record: Readings,
  value: number,
  putAt: number | string,
): string {
  return [record.version ?? "", record.stated, value, putAt].join("|");
}

function readStamp(row: Held) {
  const [version = "", stated = "", value = "", putAt = ""] = (
    row.externalSourceVersion ?? ""
  ).split("|");
  return { version, stated, value, putAt };
}

const movedByPerson = (row: Held) =>
  readStamp(row).putAt !== String(row.measuredAt.getTime());

class Writer {
  readonly touched: Touched = [];
  private readonly held: Map<string, Held>;

  constructor(
    private readonly tx: Prisma.TransactionClient,
    private readonly userId: string,
    held: Held[],
  ) {
    this.held = new Map(held.map((row) => [row.externalId!, row]));
  }

  async write(record: Readings | Withdrawn): Promise<VitalStatus> {
    const held = record.externalIds.flatMap((id) => this.held.get(id) ?? []);
    if (held.some(deletedInHealthLog)) {
      return { status: "skipped", reason: "deleted_in_healthlog" };
    }
    const live = held.filter((row) => row.deletedAt === null);
    const { version } = record;
    if (version && held.some((row) => version < readStamp(row).version)) {
      return {
        status: "duplicate",
        ...(live.length > 0 && {
          externalIds: live.map((row) => row.externalId!),
        }),
      };
    }
    if (record.kind === "withdrawn") {
      if (live.length === 0) return { status: "skipped", reason: "withdrawn" };
      await this.takeBack(live, version);
      return { status: "removed" };
    }
    return this.store(record, held, live);
  }

  private async store(
    record: Readings,
    held: Held[],
    live: Held[],
  ): Promise<VitalStatus> {
    const { version } = record;
    const externalIds = record.rows.map((row) => row.externalId);
    const dropped = live.filter((h) => !externalIds.includes(h.externalId!));
    if (dropped.length > 0 && dropped.length < live.length) {
      return { status: "skipped", reason: "no_value" };
    }
    const stored = record.rows.map((row) =>
      held.find((h) => h.externalId === row.externalId),
    );
    const unchanged = record.rows.every((row, i) => {
      const has = stored[i];
      if (!has || has.deletedAt !== null) return false;
      const said = readStamp(has);
      return said.stated === record.stated && said.value === String(row.value);
    });
    if (unchanged) {
      // A newer version that says the same: only what is older than it changes.
      for (const has of stored) await this.change(has!, {}, version);
      return { status: "duplicate", externalIds };
    }

    await this.takeBack(dropped, version);
    const moved = stored.find((has) => has && movedByPerson(has));
    const sameTime = stored.find(
      (has) => has && readStamp(has).stated === record.stated,
    );
    const at = await this.freeInstant(
      record,
      (moved ?? sameTime)?.measuredAt ?? record.at,
    );
    for (const [i, row] of record.rows.entries()) {
      const has = stored[i];
      const says = {
        value: row.value,
        measuredAt: at,
        externalSourceVersion: stampOf(
          record,
          row.value,
          moved ? "" : at.getTime(),
        ),
        ...REVIVED_ROW,
      };
      const next = has
        ? await this.tx.measurement.update({
            where: { id: has.id },
            data: { ...says, syncVersion: { increment: 1 } },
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
      this.held.set(row.externalId, next);
      this.touched.push(...(has ? [has, next] : [next]));
    }
    return { status: live.length > 0 ? "updated" : "inserted", externalIds };
  }

  /**
   * The first instant from `from` on that no other row holds for the
   * record's types. Readings of one type at one instant are one row by the
   * table's key, and a clinic writes several under one minute or one day, so
   * the later ones stand a millisecond on, which nothing shows.
   */
  private async freeInstant(record: Readings, from: Date): Promise<Date> {
    const others = await this.tx.measurement.findMany({
      where: {
        userId: this.userId,
        source: CLINIC_SOURCE,
        type: { in: record.rows.map((row) => row.type) },
        measuredAt: { gte: from, lt: new Date(from.getTime() + 60_000) },
        NOT: { externalId: { in: record.externalIds } },
      },
      select: { measuredAt: true },
      orderBy: { measuredAt: "asc" },
    });
    let at = from.getTime();
    for (const { measuredAt } of others) {
      if (measuredAt.getTime() > at) break;
      at = measuredAt.getTime() + 1;
    }
    return new Date(at);
  }

  private async takeBack(rows: Held[], version: string | null): Promise<void> {
    const gone = appleHealthDeletion();
    for (const row of rows) {
      await this.change(
        row,
        { ...gone, syncVersion: { increment: 1 } },
        version,
      );
      this.touched.push(row);
    }
  }

  /** With the version that said so, so an older one sent late does not undo it. */
  private async change(
    row: Held,
    data: Prisma.MeasurementUpdateInput,
    version: string | null,
  ): Promise<void> {
    const stamp = row.externalSourceVersion ?? "";
    const next = version ? version + stamp.slice(stamp.indexOf("|")) : stamp;
    if (next === stamp && Object.keys(data).length === 0) return;
    this.held.set(
      row.externalId!,
      await this.tx.measurement.update({
        where: { id: row.id },
        data: { ...data, externalSourceVersion: next },
        select: HELD,
      }),
    );
  }
}

/** Each record's status, in input order; a skip is passed through. */
export async function writeClinicVitals(input: {
  userId: string;
  records: readonly FhirVitalMapping[];
}): Promise<VitalStatus[]> {
  const { userId, records } = input;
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
      const done = await writeAll(tx, userId, writes);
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
  writes: ReadonlyArray<{ record: Readings | Withdrawn }>,
): Promise<{ statuses: VitalStatus[]; touched: Touched }> {
  const held = await tx.measurement.findMany({
    where: {
      userId,
      source: CLINIC_SOURCE,
      externalId: { in: writes.flatMap(({ record }) => record.externalIds) },
    },
    select: HELD,
  });
  const writer = new Writer(tx, userId, held);
  const statuses: VitalStatus[] = [];
  for (const { record } of writes) statuses.push(await writer.write(record));
  return { statuses, touched: writer.touched };
}
