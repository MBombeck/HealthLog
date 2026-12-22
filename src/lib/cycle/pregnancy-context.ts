/**
 * Whether a record is in a pregnancy or postpartum state, for every surface
 * outside the cycle page that frames weight: the Health Score's personal
 * weight goal and its body-shape pillar, the weight personal records, the
 * weight and BMI targets of the Insights pages and the overview, the BMI
 * status note, the doctor report's BMI category, the Coach's weight nudge
 * and the BMI achievement. While the state holds, weight is shown as data
 * and never measured against a goal or a BMI band, nudged about, or
 * celebrated (`src/__tests__/pregnancy-weight-framing-guard.test.ts`).
 *
 * One point read (`loadPregnancyFields`). A record that never set up cycle
 * tracking, or has the cycle module off (its own switch or the operator's),
 * has no state here. A database client without the cycle model (a unit
 * test's partial mock) reads as no state.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { whoWeightBandsApply } from "@/lib/analytics/classifications";
import { resolveWeightTargetOverride } from "@/lib/analytics/effective-range";
import { ageInYears } from "@/lib/tz/date-only";
import { DEFAULT_TIMEZONE, userDayKey } from "@/lib/tz/format";

import { resolvePregnancyState } from "./pregnancy";
import { loadPregnancyFields } from "./pregnancy-store";

export async function pregnancyContextActive(
  db: Pick<PrismaClient, "cycleProfile">,
  userId: string,
  timezone: string,
  now: Date = new Date(),
): Promise<boolean> {
  const fields = await loadPregnancyFields(db, userId);
  if (!fields) return false;
  return resolvePregnancyState(fields, userDayKey(now, timezone))
    .predictionsPaused;
}

/**
 * The same read for a Health Score run, keyed off its input. While a state
 * holds, the body-shape pillar (waist) does not count and the weight goal
 * shows no distance: the body is supposed to change, and a score that fell
 * for it would be framing it.
 */
export function pregnancyContextFor(
  db: Pick<PrismaClient, "cycleProfile">,
  input: { userId: string; now: Date; profile: { timezone: string } },
): Promise<boolean> {
  return pregnancyContextActive(
    db,
    input.userId,
    input.profile.timezone,
    input.now,
  );
}

/**
 * The same state per calendar day, for a reader that classifies a series of
 * days (the BMI achievement's green days): true for a day key inside the
 * pregnancy or its postpartum weeks. One read, then pure.
 */
export async function pregnancyDayTest(
  db: Pick<PrismaClient, "cycleProfile">,
  userId: string,
): Promise<(dayKey: string) => boolean> {
  const fields = await loadPregnancyFields(db, userId);
  if (!fields) return () => false;
  return (dayKey) => resolvePregnancyState(fields, dayKey).predictionsPaused;
}

/** `pregnancyContextActive` for a user row: its id and its zone. */
export function weightFramingPaused(
  db: Pick<PrismaClient, "cycleProfile">,
  user: { id: string; timezone?: string | null },
  now: Date = new Date(),
): Promise<boolean> {
  return pregnancyContextActive(
    db,
    user.id,
    user.timezone ?? DEFAULT_TIMEZONE,
    now,
  );
}

/** The record facts `whoWeightBandsFor` reads off the user row. */
export interface WeightFramingUser {
  id: string;
  timezone?: string | null;
  dateOfBirth: Date | null;
  managedProfileAt: Date | null;
}

/**
 * Whether the adult WHO weight and BMI cut-offs may grade this record now
 * (`whoWeightBandsApply`): the record's age, whether it is managed, and the
 * pregnancy state, in one read.
 */
export async function whoWeightBandsFor(
  db: Pick<PrismaClient, "cycleProfile">,
  user: WeightFramingUser,
  now: Date = new Date(),
): Promise<boolean> {
  return whoWeightBandsApply({
    ageYears: ageInYears(
      user.dateOfBirth,
      user.timezone ?? DEFAULT_TIMEZONE,
      now,
    ),
    managedProfile: user.managedProfileAt != null,
    pregnancy: await weightFramingPaused(db, user, now),
  });
}

/**
 * Whether a weight range may grade this record (the Coach's weight nudge): the
 * person's own target outside a pregnancy, the WHO default only where
 * `whoWeightBandsFor` says the adult cut-offs apply. Reads the record row.
 */
export async function weightRangeGrades(
  db: Pick<PrismaClient, "cycleProfile" | "user">,
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      timezone: true,
      thresholdsJson: true,
      dateOfBirth: true,
      managedProfileAt: true,
    },
  });
  if (!user) return false;
  const record = { ...user, id: userId };
  return resolveWeightTargetOverride(user.thresholdsJson)
    ? !(await weightFramingPaused(db, record, now))
    : whoWeightBandsFor(db, record, now);
}

/**
 * `pregnancyDayTest` with the record's age beside it, for a reader that
 * grades a series of days on the adult WHO cut-offs (the BMI achievement's
 * green days): true for a day they grade. One read, then pure.
 */
export async function whoWeightBandsDayTest(
  db: Pick<PrismaClient, "cycleProfile">,
  user: WeightFramingUser,
  now: Date = new Date(),
): Promise<(dayKey: string) => boolean> {
  const inPregnancy = await pregnancyDayTest(db, user.id);
  const adult = whoWeightBandsApply({
    ageYears: ageInYears(
      user.dateOfBirth,
      user.timezone ?? DEFAULT_TIMEZONE,
      now,
    ),
    managedProfile: user.managedProfileAt != null,
    pregnancy: false,
  });
  return (dayKey) => adult && !inPregnancy(dayKey);
}

/**
 * The person's own weight target, or none while a pregnancy or its
 * postpartum weeks hold, with the state beside it for a caller that judges
 * more than the target, and whether the adult WHO cut-offs may grade the
 * record (`whoWeightBandsApply`).
 */
export async function weightTargetFor(
  db: Pick<PrismaClient, "cycleProfile">,
  userId: string,
  user: {
    timezone?: string | null;
    thresholdsJson?: unknown;
    dateOfBirth: Date | null;
    managedProfileAt: Date | null;
  } | null,
  now: Date = new Date(),
): Promise<{
  pregnancy: boolean;
  whoBands: boolean;
  target: { min: number; max: number } | null;
}> {
  const pregnancy = await weightFramingPaused(
    db,
    { id: userId, timezone: user?.timezone },
    now,
  );
  return {
    pregnancy,
    whoBands: whoWeightBandsApply({
      ageYears: ageInYears(
        user?.dateOfBirth ?? null,
        user?.timezone ?? DEFAULT_TIMEZONE,
        now,
      ),
      managedProfile: user?.managedProfileAt != null,
      pregnancy,
    }),
    target: pregnancy
      ? null
      : resolveWeightTargetOverride(user?.thresholdsJson),
  };
}
