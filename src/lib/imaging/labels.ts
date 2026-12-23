/**
 * The imaging labels a client needs, kept apart from the schema module
 * (`./shared.ts`) so a component that only names an exam does not pull the
 * schema library into its route.
 */

/**
 * The examined region as one phrase: the body part with its side, either
 * alone, or null when the exam has neither. The side is never set straight
 * after the part as an adjective: in a language with grammatical gender the
 * adjective would have to agree with whatever noun the person typed
 * ("Coluna lombar esquerdo"). The frame a visit's body site uses
 * (`encounters.bodySiteWithSide`, "Knee (left)") sets it apart instead, and
 * the side labels are phrased to stand on their own ("lado esquerdo", "côté
 * gauche"), so the phrase reads right for every part.
 */
export function imagingRegionLabel(
  t: (key: string, params?: Record<string, string | number>) => string,
  bodyPart: string | null,
  /** An `ImagingSide`, as the enum constant. */
  side: string | null,
): string | null {
  const part = bodyPart?.trim() || null;
  const sideLabel = side ? t(`imaging.side.${side}`) : null;
  if (part && sideLabel) {
    return t("encounters.bodySiteWithSide", { site: part, side: sideLabel });
  }
  return part ?? sideLabel;
}
