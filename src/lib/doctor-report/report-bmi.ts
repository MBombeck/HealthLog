import { adultReferencesApply } from "@/lib/analytics/classifications";
import { ageInYears } from "@/lib/tz/date-only";
import { bmiOf } from "@/lib/analytics/classifications";
import { whoWeightBandsFor } from "@/lib/cycle/pregnancy-context";
import { prisma } from "@/lib/db";
import { bmiIsComputed } from "@/lib/measurements/bmi-read";
import type { DoctorReportStats } from "@/lib/doctor-report-types";

export interface ReportBmi {
  /** The latest weight over the profile height, to one decimal. */
  value: number | null;
  /**
   * Whether the BMI rows a scale stored stay in the report: only without a
   * height in the profile (`bmi-read.ts`), and not where no BMI belongs in it
   * at all.
   */
  keepStored: boolean;
  /** Whether the adult references grade the record at all, BMI or not. */
  adultReferences: boolean;
}

/**
 * The one BMI a doctor report states. Every renderer grades it on the adult
 * WHO cut-offs, so there is none where they do not grade the record
 * (`whoWeightBandsFor`): a child's record, or a pregnancy at the end of the
 * period.
 */
export async function reportBmi(
  userId: string,
  profile: {
    heightCm: number | null;
    dateOfBirth: Date | null;
    managedProfileAt: Date | null;
  } | null,
  weight: DoctorReportStats | undefined,
  timezone: string,
  end: Date,
): Promise<ReportBmi> {
  const adultReferences = adultReferencesApply(
    ageInYears(profile?.dateOfBirth, timezone, end),
  );
  const graded =
    profile == null ||
    (await whoWeightBandsFor(
      prisma,
      { ...profile, id: userId, timezone },
      end,
    ));
  if (!graded) return { value: null, keepStored: false, adultReferences };
  const heightCm = profile?.heightCm;
  if (!bmiIsComputed(heightCm))
    return { value: null, keepStored: true, adultReferences };
  if (!weight) return { value: null, keepStored: false, adultReferences };
  return {
    value: Math.round(bmiOf(weight.latest, heightCm) * 10) / 10,
    keepStored: false,
    adultReferences,
  };
}
