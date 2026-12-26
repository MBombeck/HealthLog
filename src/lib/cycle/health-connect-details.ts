/**
 * Which Health Connect record filled which field of a cycle day.
 *
 * A day-log is one row per date, and a flow or period record owns it through
 * its `externalId`. The five cycle-detail records (intermenstrual bleeding,
 * basal body temperature, ovulation test, cervical mucus, sexual activity)
 * each fill one field of a day instead, often a day another record owns.
 * Health Connect reports a deleted record by its id alone, so the day keeps
 * `<field>:<record uuid>` in `hcRecordRefs` for each field such a record
 * filled, and a delete takes back that field and nothing else.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { HcCycleWriter } from "@/lib/import/health-connect/cycle-days";
import {
  HC_CYCLE_DETAIL_CLEARED,
  type HcCycleDetailField,
} from "@/lib/import/health-connect/records";
import { deleteHealthConnectCycleDayLogs } from "./delete-health-connect";
import type { DeletionMark } from "./deletion-guard";
import { cycleDeletionMark } from "./stored-data";

const SOURCE = "HEALTH_CONNECT" as const;

export const HC_CYCLE_DETAIL_FIELDS = Object.keys(
  HC_CYCLE_DETAIL_CLEARED,
) as HcCycleDetailField[];

/** `<field>:<uuid>`, the mark a day keeps for the record behind a field. */
export function hcCycleDetailRef(
  field: HcCycleDetailField,
  uuid: string,
): string {
  return `${field}:${uuid}`;
}

function parseRef(
  ref: string,
): { field: HcCycleDetailField; uuid: string } | null {
  const at = ref.indexOf(":");
  if (at < 0) return null;
  const field = ref.slice(0, at) as HcCycleDetailField;
  if (!(field in HC_CYCLE_DETAIL_CLEARED)) return null;
  return { field, uuid: ref.slice(at + 1) };
}

/** The fields of a day that detail records filled, by its `hcRecordRefs`. */
export function hcCycleDetailFields(
  refs: readonly string[] | null | undefined,
): Set<HcCycleDetailField> {
  return new Set((refs ?? []).flatMap((ref) => parseRef(ref)?.field ?? []));
}

/**
 * Mark day `id` as holding `field` from record `uuid`. A field holds one
 * record's value, so an earlier record's mark for the same field goes.
 */
export async function claimHcCycleDetail(
  prisma: PrismaClient,
  id: string,
  field: HcCycleDetailField,
  uuid: string,
): Promise<void> {
  const prefix = `${field}:%`;
  const ref = hcCycleDetailRef(field, uuid);
  await prisma.$executeRaw`
    UPDATE cycle_day_logs
       SET hc_record_refs = ARRAY(
             SELECT r FROM unnest(hc_record_refs) AS r WHERE r NOT LIKE ${prefix}
           ) || ${ref}::text
     WHERE id = ${id}`;
}

/**
 * Take back the fields the listed records filled: each field goes back to
 * "not logged" and loses its mark. `keepDay` names, per record, the one day
 * whose mark stays (the day a re-sent record still names). A day the Health
 * Connect detail records alone had created, with nothing else on it, is
 * removed the way a deleted flow day is. A field on a day that is no longer
 * Health Connect's (the person took it over) keeps its value; only the mark
 * goes. Answers the record ids that took anything back.
 */
export async function releaseHcCycleDetails(
  prisma: PrismaClient,
  userId: string,
  timezone: string | null,
  uuids: readonly string[],
  keepDay: ReadonlyMap<string, string> = new Map(),
): Promise<Set<string>> {
  const hit = new Set<string>();
  if (uuids.length === 0) return hit;
  const wanted = new Set(uuids);
  const candidates = uuids.flatMap((uuid) =>
    HC_CYCLE_DETAIL_FIELDS.map((field) => hcCycleDetailRef(field, uuid)),
  );
  const mark = await cycleDeletionMark(prisma, userId);
  const rows = await prisma.cycleDayLog.findMany({
    where: { userId, hcRecordRefs: { hasSome: candidates } },
    select: {
      id: true,
      date: true,
      source: true,
      externalId: true,
      notesEncrypted: true,
      deletedAt: true,
      hcRecordRefs: true,
    },
  });
  if (rows.length === 0) return hit;
  let writer: HcCycleWriter | null = null;
  const emptied: Array<{ id: string; date: string }> = [];
  for (const row of rows) {
    const released = row.hcRecordRefs
      .map((ref) => ({ ref, parsed: parseRef(ref) }))
      .filter(
        ({ parsed }) =>
          parsed !== null &&
          wanted.has(parsed.uuid) &&
          keepDay.get(parsed.uuid) !== row.date,
      );
    if (released.length === 0) continue;
    if (row.deletedAt === null && row.source === SOURCE) {
      writer ??= await HcCycleWriter.load(prisma, userId, timezone, mark);
      for (const { parsed } of released) {
        await writer.writeFields(
          row.date,
          HC_CYCLE_DETAIL_CLEARED[parsed!.field],
        );
      }
    }
    const gone = released.map((r) => r.ref);
    for (const { parsed } of released) hit.add(parsed!.uuid);
    await prisma.$executeRaw`
      UPDATE cycle_day_logs
         SET hc_record_refs = ARRAY(
               SELECT r FROM unnest(hc_record_refs) AS r WHERE r <> ALL(${gone}::text[])
             )
       WHERE id = ${row.id}`;
    const left = row.hcRecordRefs.length - gone.length;
    if (
      left === 0 &&
      row.deletedAt === null &&
      row.source === SOURCE &&
      row.externalId === null &&
      row.notesEncrypted === null
    ) {
      emptied.push({ id: row.id, date: row.date });
    }
  }
  if (emptied.length > 0) {
    await deleteHealthConnectCycleDayLogs(userId, emptied);
  }
  return hit;
}

/**
 * Tombstone the days a flow or period record named, as
 * `deleteHealthConnectCycleDayLogs` does, except a day that also holds a
 * cycle-detail record's field: that day loses its flow and its record id
 * and keeps the detail.
 */
export async function retireHcFlowDays(
  prisma: PrismaClient,
  userId: string,
  timezone: string | null,
  rows: ReadonlyArray<{ id: string; date: string; hcRecordRefs: string[] }>,
  /** Read before `rows` (`cycleDeletionMark`). */
  mark: DeletionMark,
  options: { releaseExternalId?: boolean } = {},
): Promise<void> {
  const plain = rows.filter((r) => r.hcRecordRefs.length === 0);
  const shared = rows.filter((r) => r.hcRecordRefs.length > 0);
  if (plain.length > 0) {
    await deleteHealthConnectCycleDayLogs(userId, plain, options);
  }
  if (shared.length === 0) return;
  const writer = await HcCycleWriter.load(prisma, userId, timezone, mark);
  for (const row of shared) {
    await writer.writeFields(row.date, { flow: null });
    // `updateMany`: the row is gone when all cycle data was just deleted.
    await prisma.cycleDayLog.updateMany({
      where: { id: row.id },
      data: { externalId: null, syncVersion: { increment: 1 } },
    });
  }
}
