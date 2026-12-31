/**
 * Vital signs a clinic recorded (source `CLINIC`, #2175), and what they count
 * for.
 *
 * They arrive from Apple Health's Health Records and are stored under a
 * source of their own, so every surface can say where they come from and no
 * day mean blends them with the person's own readings.
 *
 * **What they count for.** `CLINIC` closes every source ladder. A day with a
 * reading of the person's own is read from that one; a clinic reading stands
 * for the day only when there is nothing else, and then it counts in charts,
 * the health score, the blood pressure target and its in-target share like
 * any other reading. Two reasons. The target bands here are the guideline's
 * office treatment ranges (`bp-targets.ts`), so a value measured in an office
 * is what they were written for. And people type their clinic's values in
 * today, where they count: the same value must not weigh differently because
 * it arrived by itself.
 *
 * The one place that leaves them out is the guided home blood pressure week
 * (`bp-home-week/read.ts`): a protocol of readings taken at home, whose
 * threshold holds only for those. Badges leave them out as they do a file
 * import, since the person recorded nothing.
 *
 * **Once, not twice.** The value typed in after the visit, or written by
 * another app, is the same reading. The other row stays and the clinic's goes
 * (`findClinicTwins`), whichever came first: the intake leaves its record
 * out, and a reading that lands later retires the clinic's row through the
 * tail every writer shares (`retireClinicCopies`), as a direct reading
 * retires its relayed copy (`relayed-copies.ts`). The comparison is
 * `same-reading.ts` with wider times: within a minute for any source, and
 * the same local day for what the person entered by hand, since nobody types
 * the minute of the measurement. A record that names only a day is compared
 * by that day.
 */
import type {
  MeasurementSource,
  MeasurementType,
  PrismaClient,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { VITAL_LOINC } from "@/lib/import/fhir-bundle/vitals";
import { getEvent } from "@/lib/logging/context";
import {
  COPY_COLUMNS,
  retirePairs,
  type Copy,
  type RetiredCopy,
} from "@/lib/measurements/relayed-copies";
import {
  findSameReadings,
  sameShownValue,
  type ComparableReading,
  type StoredTwin,
  type TwinSpan,
} from "@/lib/measurements/same-reading";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { resolveUserTimezone } from "@/lib/tz/resolver";

export const CLINIC_SOURCE = "CLINIC" satisfies MeasurementSource;

/** Sources whose readings no badge counts: the person recorded nothing. */
export const NOT_RECORDED_BY_PERSON = [
  "IMPORT",
  CLINIC_SOURCE,
] as const satisfies readonly MeasurementSource[];

/** The types a clinical record can state. */
export const CLINIC_VITAL_TYPES: readonly MeasurementType[] = [
  ...new Set(Object.values(VITAL_LOINC).map((spec) => spec.type)),
];

/** Typed in by the person, or for them on their word. */
const HAND_ENTERED = [
  "MANUAL",
  "TELEGRAM",
  "MCP",
] as const satisfies readonly MeasurementSource[];

const DAY_MS = 86_400_000;
const NOON_MS = DAY_MS / 2;
/** A clinic writes a time to the minute. */
const SAME_TIME_MS = 60_000;

/** Stored for a record that names a day and no time (`fhirInstant`). */
function isDayAnchor(at: Date): boolean {
  const ms = at.getTime() - Math.floor(at.getTime() / DAY_MS) * DAY_MS;
  return ms >= NOON_MS && ms < NOON_MS + 1_000;
}

/** A clinic reading to compare; `dayOnly` when its record names no time. */
export type ClinicReading = ComparableReading & { dayOnly?: boolean };

const daySpan =
  (tz: string): TwinSpan =>
  ({ measuredAt }) => {
    const day = isDayAnchor(measuredAt)
      ? // eslint-disable-next-line healthlog/no-utc-day-key -- UTC by design: the anchor is noon UTC of the day the record names
        measuredAt.toISOString().slice(0, 10)
      : userDayKey(measuredAt, tz);
    return {
      from: startOfLocalDayKey(day, tz),
      to: new Date(startOfLocalDayKey(shiftDateKey(day, 1), tz).getTime() - 1),
    };
  };

/**
 * The indexes of the clinic readings another source states too, with the row
 * that does. A reading the person deleted still states what was measured when
 * `deletedByPerson` asks for it, so the clinic's copy does not bring it back;
 * a live one wins.
 */
export async function findClinicTwins(
  db: Pick<PrismaClient, "$queryRaw">,
  userId: string,
  readings: readonly ClinicReading[],
  tz: string,
  opts: { deletedByPerson?: boolean } = {},
): Promise<Map<number, StoredTwin>> {
  const wholeDay = daySpan(tz);
  const sameTime: TwinSpan = (row) =>
    ((row as ClinicReading).dayOnly ?? isDayAnchor(row.measuredAt))
      ? wholeDay(row)
      : {
          from: new Date(row.measuredAt.getTime() - SAME_TIME_MS),
          to: new Date(row.measuredAt.getTime() + SAME_TIME_MS),
        };
  const shared = { sameValue: sameShownValue, ...opts };
  const anySource = await findSameReadings(
    db,
    userId,
    { not: CLINIC_SOURCE },
    readings,
    { ...shared, spanOf: sameTime },
  );
  const byHand = await findSameReadings(
    db,
    userId,
    { anyOf: HAND_ENTERED },
    readings,
    { ...shared, spanOf: wholeDay },
  );
  for (const [i, twin] of byHand) {
    const known = anySource.get(i);
    if (!known || (known.deletedAt && !twin.deletedAt)) anySource.set(i, twin);
  }
  return anySource;
}

/** Clinic readings read at a time. */
const PAGE = 1_000;

/**
 * Retire the clinic readings that what was just written states too, and
 * answer which went, for their days to fold again. Runs after every
 * measurement write, so an account without clinic readings costs one index
 * probe. Best effort like the rest of that tail: a failure is reported, and
 * the next write finds what is left.
 */
export async function retireClinicCopies(
  userId: string,
  written: ReadonlyArray<{ type: MeasurementType; measuredAt: Date }>,
): Promise<RetiredCopy[]> {
  const retired: RetiredCopy[] = [];
  let first = Infinity;
  let last = -Infinity;
  const types = new Set<MeasurementType>();
  for (const { type, measuredAt } of written) {
    if (!CLINIC_VITAL_TYPES.includes(type)) continue;
    types.add(type);
    first = Math.min(first, measuredAt.getTime());
    last = Math.max(last, measuredAt.getTime());
  }
  if (types.size === 0) return retired;
  // A correction of one half changes the pair.
  if (types.has("BLOOD_PRESSURE_SYS")) types.add("BLOOD_PRESSURE_DIA");
  if (types.has("BLOOD_PRESSURE_DIA")) types.add("BLOOD_PRESSURE_SYS");
  try {
    let from: Date | null = new Date(first - DAY_MS);
    while (from) {
      const page: Copy[] = await prisma.measurement.findMany({
        where: {
          userId,
          source: CLINIC_SOURCE,
          type: { in: [...types] },
          deletedAt: null,
          measuredAt: { gte: from, lte: new Date(last + DAY_MS) },
        },
        select: COPY_COLUMNS,
        orderBy: { measuredAt: "asc" },
        // dense-take: a page, not a cap; the loop reads on from its last instant.
        take: PAGE,
      });
      if (page.length === 0) break;
      // A full page may end between the two halves of a blood pressure, so
      // its last instant opens the next one.
      const next: Date | null =
        page.length === PAGE ? page[page.length - 1]!.measuredAt : null;
      const whole = next ? page.filter((c) => c.measuredAt < next) : page;
      const twins = await findClinicTwins(
        prisma,
        userId,
        whole,
        await resolveUserTimezone(userId),
      );
      const pairs = [...twins].map(([i, twin]) => ({
        copy: whole[i]!,
        directId: twin.id,
      }));
      if (pairs.length > 0) retired.push(...(await retirePairs(userId, pairs)));
      from = next;
    }
  } catch (err) {
    const message = `retiring clinic readings failed for ${userId}: ${err}`;
    const event = getEvent();
    if (event) event.addWarning(message);
    else console.warn(message);
  }
  return retired;
}
