/**
 * Heights from Apple Health's clinical records or Health Connect onto the
 * profile. The profile holds one height, which BMI and the waist-to-height
 * ratio read; the newest one offered fills it when the profile has none, and
 * a height already set is never overwritten. No history is kept, so a delete
 * at the source does not take the height back.
 */
import { afterIdentityFieldsChanged } from "@/lib/auth/identity-change";
import { prisma } from "@/lib/db";

/** The profile's height bounds (`PUT /api/auth/profile`). */
const HEIGHT_MIN_CM = 50;
const HEIGHT_MAX_CM = 300;

/** Why a height did not reach the profile. */
export const HEIGHT_SKIP_REASONS = [
  "out_of_range",
  "profile_height_set",
] as const;

export type HeightOutcome =
  "inserted" | "unchanged" | (typeof HEIGHT_SKIP_REASONS)[number];

/** What became of each height, in input order. */
export async function fillProfileHeight(
  userId: string,
  heights: ReadonlyArray<{ heightCm: number; at: Date }>,
): Promise<HeightOutcome[]> {
  if (heights.length === 0) return [];
  const plausible = (h: { heightCm: number }) =>
    h.heightCm >= HEIGHT_MIN_CM && h.heightCm <= HEIGHT_MAX_CM;
  const newest = heights
    .filter(plausible)
    .reduce<(typeof heights)[number] | null>(
      (best, h) => (best === null || h.at > best.at ? h : best),
      null,
    );
  let filled = false;
  if (newest) {
    const { count } = await prisma.user.updateMany({
      where: { id: userId, heightCm: null },
      data: { heightCm: newest.heightCm },
    });
    filled = count > 0;
    if (filled) {
      await afterIdentityFieldsChanged(userId, {
        anthropometrics: true,
        timezone: false,
      });
    }
  }
  const stored = filled
    ? newest!.heightCm
    : (
        await prisma.user.findUnique({
          where: { id: userId },
          select: { heightCm: true },
        })
      )?.heightCm;
  return heights.map((h) => {
    if (!plausible(h)) return "out_of_range";
    if (filled && h === newest) return "inserted";
    return stored != null && Math.abs(stored - h.heightCm) < 0.5
      ? "unchanged"
      : "profile_height_set";
  });
}
