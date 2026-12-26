/**
 * The MCP half of the weight framing rule (`whoWeightBandsFor`): the BMI
 * metric keeps its values on every record and loses its adult band where the
 * band does not grade the record.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { whoWeightBandsFor } from "@/lib/cycle/pregnancy-context";
import { prisma } from "@/lib/db";

interface BandedMetric {
  measurementType: MeasurementType;
  band: unknown;
}

/** The adult WHO BMI band, only where it grades the record (`whoWeightBandsFor`). */
export async function withWeightFraming<M extends BandedMetric>(
  userId: string,
  metric: M,
): Promise<M> {
  if (metric.measurementType !== "BODY_MASS_INDEX" || !metric.band) {
    return metric;
  }
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { timezone: true, dateOfBirth: true, managedProfileAt: true },
  });
  const graded =
    user && (await whoWeightBandsFor(prisma, { id: userId, ...user }));
  return graded ? metric : { ...metric, band: null };
}
