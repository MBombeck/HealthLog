import type { RhythmClassification } from "@/generated/prisma/enums";

/**
 * The ECG rhythm verdict a Withings reading carries, as a create fragment: an
 * absent verdict stays absent rather than writing `null` over a value another
 * source already stored.
 */
export function rhythmField(m: {
  rhythmClassification?: RhythmClassification | null;
}): { rhythmClassification?: RhythmClassification } {
  return m.rhythmClassification
    ? { rhythmClassification: m.rhythmClassification }
    : {};
}
