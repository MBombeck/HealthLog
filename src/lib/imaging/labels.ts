/**
 * The imaging labels a client needs, kept apart from the schema module
 * (`./shared.ts`) so a component that only names an exam does not pull the
 * schema library into its route.
 */
import { IMAGING_MODALITIES } from "./shared";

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

/**
 * An exam by its kind and region, "MRI, Knee (left)", from the
 * `<modality> <side>` code the day view and the timeline carry beside the
 * region. A kind this bundle does not know is left out rather than shown raw.
 */
export function imagingExamName(
  t: (key: string, params?: Record<string, string | number>) => string,
  bodyPart: string,
  code: string | null,
): string {
  const [modality, side] = (code ?? "").split(" ");
  const known = (IMAGING_MODALITIES as readonly string[]).includes(modality);
  return (
    [
      known ? t(`imaging.modality.${modality}`) : null,
      imagingRegionLabel(t, bodyPart, side || null),
    ]
      .filter(Boolean)
      .join(", ") || t("nav.imaging")
  );
}
