/**
 * Which stored series answers for BMI, the one rule for every reader that
 * hands a BMI series on (the Coach's series and tables, the MCP reads, the
 * medication effect view, a day read for a model).
 *
 * With a height in the profile BMI is weight over that height squared, on
 * every day there is a weight, so it is read from `WEIGHT` and moves exactly
 * as weight does. The `BODY_MASS_INDEX` rows a scale or a health app stored
 * were computed with a height of their own; they answer only while the
 * profile has none. The app's BMI tile, page and report follow the same rule
 * through `bmiOf` (#1976).
 *
 * `src/__tests__/bmi-read-guard.test.ts` lists the readers.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { bmiOf } from "@/lib/analytics/classifications";
import { prisma } from "@/lib/db";

const BMI: MeasurementType = "BODY_MASS_INDEX";
const WEIGHT: MeasurementType = "WEIGHT";

/** The stored series a type is read from, and what its values are scaled by. */
export interface StoredSeries {
  type: MeasurementType;
  factor: number;
}

/** Whether BMI is computed for a profile, rather than read off the scale. */
export function bmiIsComputed(
  heightCm: number | null | undefined,
): heightCm is number {
  return heightCm != null && Number.isFinite(heightCm) && heightCm > 0;
}

/** The series BMI is read from for a profile height. Pure. */
export function bmiSeriesFor(
  heightCm: number | null | undefined,
): StoredSeries {
  return bmiIsComputed(heightCm)
    ? { type: WEIGHT, factor: bmiOf(1, heightCm) }
    : { type: BMI, factor: 1 };
}

/** The series `type` is read from on this record: itself, but for BMI. */
export async function storedSeriesFor(
  userId: string,
  type: MeasurementType,
): Promise<StoredSeries> {
  if (type !== BMI) return { type, factor: 1 };
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { heightCm: true },
  });
  return bmiSeriesFor(user?.heightCm);
}

/**
 * `types` with BMI replaced by the series that answers for it, for a reader
 * that fetches several types in one statement. `bmi` is null when BMI was not
 * asked for or is read as stored; otherwise the caller hands the weight on as
 * BMI too, and drops it as weight where `types` did not name it.
 */
export async function storedTypesFor(
  userId: string,
  types: readonly MeasurementType[],
): Promise<{ types: readonly MeasurementType[]; bmi: StoredSeries | null }> {
  if (!types.includes(BMI)) return { types, bmi: null };
  const bmi = await storedSeriesFor(userId, BMI);
  if (bmi.type === BMI) return { types, bmi: null };
  return {
    types: [...new Set(types.map((type) => (type === BMI ? bmi.type : type)))],
    bmi,
  };
}
