/**
 * What an Apple Health sample may do to a cycle day, and what goes with it
 * when it is deleted. The rule and its marks are in `./apple-health-marks.ts`.
 *
 * A day written before the marks existed does not say who filled which field.
 * Nothing is guessed about it in the stored data. When a sample reaches such
 * a day again, {@link personWroteDay} looks for the person's hand: if there is
 * a trace, the whole day counts as theirs and keeps everything; if there is
 * none, it is Apple Health's as before.
 */
import type { Prisma } from "@/generated/prisma/client";
import { decrypt, encrypt } from "@/lib/crypto";
import {
  ensureCycleForBleedingDay,
  removeCycleStartedOn,
  stillBleeds,
} from "@/lib/cycle/cycle-boundaries";
import { readDayWithLinks } from "@/lib/cycle/day-log-links";
import {
  afterSample,
  DAY_FIELD_EMPTY,
  DAY_FIELDS,
  dayValues,
  isEmptyValue,
  isMarked,
  mayFill,
  SEALED_FIELDS,
  symptomTakenOff,
  UNREADABLE,
  withoutAppleMarks,
  withoutSample,
  type DayField,
  type DayValues,
} from "@/lib/cycle/apple-health-marks";
import type { DayLogWithLinks } from "@/lib/cycle/dto";
import { appleHealthDeletion } from "@/lib/sync/tombstone-repost";
import type { CycleDayLogInput } from "@/lib/validations/cycle";

type Tx = Prisma.TransactionClient;

/**
 * Whether anything shows the person's hand on a day without marks: content no
 * sample carries, a symptom they ticked, or an entry in the audit log that
 * names the day. The log is kept for 365 days by default, and the phone's
 * batch names no days in it, so a flow typed on the phone leaves no trace.
 */
export async function personWroteDay(
  db: Tx,
  row: DayLogWithLinks,
): Promise<boolean> {
  if (
    row.notesEncrypted !== null ||
    row.temperatureExcluded ||
    row.cervixPosition !== null ||
    row.cervixFirmness !== null ||
    row.cervixOpening !== null ||
    (row.symptomLinks ?? []).some((link) => link.source === "MANUAL")
  ) {
    return true;
  }
  const entry = await db.auditLog.findFirst({
    where: {
      userId: row.userId,
      OR: [
        {
          action: { in: ["cycle.day-log.update", "cycle.day-log.upsert"] },
          details: { contains: `"dayLogId":"${row.id}"` },
        },
        {
          action: "cycle.period.boundary",
          details: { contains: `"date":"${row.date}"` },
        },
      ],
    },
    select: { id: true },
  });
  return entry !== null;
}

/** Hand a day to the person without touching what it holds. */
async function handToPerson(db: Tx, id: string): Promise<DayLogWithLinks> {
  await db.cycleDayLog.update({
    where: { id },
    data: {
      source: "MANUAL",
      externalId: null,
      syncVersion: { increment: 1 },
    },
  });
  return readDayWithLinks(id, db);
}

/**
 * The live day a sample is about to write to, and what of the sample may be
 * written. `marks: false` is a day from before the marks with no trace of the
 * person: the sample writes it as it always did.
 */
export async function shareOfSample<E extends CycleDayLogInput>(
  db: Tx,
  id: string,
  entry: E,
): Promise<{ day: DayLogWithLinks; entry: E; marks: boolean }> {
  let day: DayLogWithLinks = await readDayWithLinks(id, db);
  if (day.source === "HEALTH_CONNECT") return { day, entry, marks: true };
  if (day.source === "APPLE_HEALTH" && !isMarked(day.hcRecordRefs)) {
    if (!(await personWroteDay(db, day))) return { day, entry, marks: false };
    day = await handToPerson(db, id);
  }
  const values = dayValues(day);
  const share = { ...entry };
  for (const field of DAY_FIELDS) {
    if (!mayFill(day.hcRecordRefs, field, values[field])) delete share[field];
  }
  if (share.symptoms) {
    share.symptoms = share.symptoms.filter(
      ({ key }) => !symptomTakenOff(day.hcRecordRefs, key),
    );
  }
  return { day, entry: share, marks: true };
}

/** The columns that empty `fields` of a day, the sealed ones included. */
function emptied(
  row: DayLogWithLinks,
  fields: readonly DayField[],
): Prisma.CycleDayLogUncheckedUpdateInput {
  const data: Record<string, unknown> = {};
  const sealed: Record<string, unknown> = {};
  for (const field of fields) {
    if (field === "note") data.notesEncrypted = null;
    else if (row.sensitiveEncrypted && SEALED_FIELDS.includes(field)) {
      sealed[field] = DAY_FIELD_EMPTY[field];
    } else data[field] = DAY_FIELD_EMPTY[field];
  }
  if (row.sensitiveEncrypted && Object.keys(sealed).length > 0) {
    data.sensitiveEncrypted = encrypt(
      JSON.stringify({
        ...JSON.parse(decrypt(row.sensitiveEncrypted)),
        ...sealed,
      }),
    );
  }
  return data;
}

/**
 * Take a sample off a live day: the fields and symptoms it brought, and the
 * whole day when nothing else is on it. `moving` is a sample that goes to
 * another date, which needs its `externalId` free.
 */
export async function takeBackSample(
  db: Tx,
  row: DayLogWithLinks,
  externalId: string,
  moving = false,
): Promise<{ removedCycle: boolean }> {
  const { userId, id, date } = row;
  const unmarked = !isMarked(row.hcRecordRefs);
  const whole = unmarked && !(await personWroteDay(db, row));
  const left = withoutSample(row.hcRecordRefs, externalId);

  const values = dayValues(row);
  const fields = left.fields.filter((field) => values[field] !== UNREADABLE);
  for (const field of fields) values[field] = DAY_FIELD_EMPTY[field];
  // Symptoms do not say which sample brought them: they go with the last one.
  const ownLinks = isMarked(left.refs)
    ? []
    : (row.symptomLinks ?? []).filter((l) => l.source === "APPLE_HEALTH");
  const empty =
    DAY_FIELDS.every((field) => isEmptyValue(values[field])) &&
    (row.symptomLinks ?? []).length === ownLinks.length;

  if (whole || empty) {
    await db.cycleDayLog.update({
      where: { id },
      data: {
        ...appleHealthDeletion(),
        // Nothing of the person's is left, so the sample may come back.
        source: "APPLE_HEALTH",
        externalId: moving ? null : externalId,
        hcRecordRefs: left.refs,
        syncVersion: { increment: 1 },
      },
    });
    const cycle = await removeCycleStartedOn(db, userId, date);
    return { removedCycle: cycle !== null };
  }

  if (ownLinks.length > 0) {
    await db.cycleSymptomLink.deleteMany({
      where: {
        dayLogId: id,
        symptomId: { in: ownLinks.map((l) => l.symptomId) },
      },
    });
  }
  await db.cycleDayLog.update({
    where: { id },
    data: {
      ...emptied(row, fields),
      hcRecordRefs: left.refs,
      ...(unmarked ? { source: "MANUAL" } : {}),
      ...(unmarked || row.externalId === externalId
        ? { externalId: null }
        : {}),
      syncVersion: { increment: 1 },
    },
  });
  const after = await readDayWithLinks(id, db);
  if (stillBleeds(after)) {
    await ensureCycleForBleedingDay(userId, date, row.tz, after, db);
    return { removedCycle: false };
  }
  // Only a bleed the sample brought takes its cycle along.
  if (!stillBleeds(row)) return { removedCycle: false };
  const cycle = await removeCycleStartedOn(db, userId, date);
  return { removedCycle: cycle !== null };
}

/** Record which fields a sample filled; a revived day starts without marks. */
export async function writeMarks(
  db: Tx,
  id: string,
  day: {
    refs: readonly string[];
    revived: boolean;
    sample: { id: string; entry: Partial<DayValues> } | null;
  },
): Promise<void> {
  const held = day.revived ? withoutAppleMarks(day.refs) : day.refs;
  const next = day.sample
    ? afterSample(held, day.sample.id, day.sample.entry)
    : held;
  const known = new Set(day.refs);
  if (next.length === known.size && next.every((ref) => known.has(ref))) return;
  await db.cycleDayLog.update({
    where: { id },
    data: { hcRecordRefs: [...next] },
  });
}

/** Take a sample off the day it was on, and free its `externalId`. */
export async function leaveDay(
  db: Tx,
  day: { id: string; deletedAt: Date | null },
  externalId: string,
): Promise<void> {
  if (day.deletedAt === null) {
    const row = await readDayWithLinks(day.id, db);
    await takeBackSample(db, row, externalId, true);
  } else {
    await db.cycleDayLog.update({
      where: { id: day.id },
      data: { externalId: null },
    });
  }
}
