import { bmiOf } from "@/lib/analytics/classifications";
import { whoWeightBandsFor } from "@/lib/cycle/pregnancy-context";
import { prisma } from "@/lib/db";
import type { DoctorReportStats } from "@/lib/doctor-report-types";

export interface ReportBmi {
  /** The latest weight over the profile height, to one decimal. */
  value: number | null;
  /**
   * Whether the BMI rows a scale stored stay in the report. They go where the
   * report states its own BMI, which would otherwise read twice, and where no
   * BMI belongs in it at all. Without a profile height or a weight in the
   * period the scale's rows are the only BMI there is, so they stay.
   */
  keepStored: boolean;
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
  const graded =
    profile == null ||
    (await whoWeightBandsFor(
      prisma,
      { ...profile, id: userId, timezone },
      end,
    ));
  if (!graded) return { value: null, keepStored: false };
  if (!weight || !profile?.heightCm) return { value: null, keepStored: true };
  return {
    value: Math.round(bmiOf(weight.latest, profile.heightCm) * 10) / 10,
    keepStored: false,
  };
}
