/**
 * The blood-pressure lines the AI prompts carry, written from the code's own
 * constants: the category ladder (`BP_LADDER`) and the age-based target bands
 * (`BP_TARGET_BANDS`), under the one scheme the app names (`BP_SCHEME`). A
 * prompt never states a blood-pressure target or threshold in prose, so the
 * narrative and the targets panel read the same numbers.
 */
import {
  BP_SCHEME,
  BP_TARGET_BANDS,
  BP_UNREMARKABLE_FROM,
  type BpTargets,
} from "@/lib/analytics/bp-targets";
import {
  BP_HYPERTENSION_FROM,
  BP_LADDER,
} from "@/lib/analytics/classifications";

type PromptLocale = "en" | "de";

export { BP_SCHEME };

/** A target band as systolic low-high / diastolic low-high. */
export function bpBandText(t: Readonly<BpTargets>): string {
  return `${t.sysLow}-${t.sysHigh}/${t.diaLow}-${t.diaHigh}`;
}

/** A band to show the shape of a target claim with: the youngest group's. */
export const BP_EXAMPLE_BAND = bpBandText(BP_TARGET_BANDS[0].targets);

/** Where hypertension starts, as systolic/diastolic. */
export const BP_HYPERTENSION_TEXT = `${BP_HYPERTENSION_FROM.sys}/${BP_HYPERTENSION_FROM.dia}`;

/** From where a value below the default band is unremarkable when untreated. */
export const BP_UNREMARKABLE_TEXT = `${BP_UNREMARKABLE_FROM.sys}/${BP_UNREMARKABLE_FROM.dia}`;

/** The default target band of each age group, in one line. */
export function bpTargetBandsText(locale: PromptLocale): string {
  return BP_TARGET_BANDS.map((band, index) => {
    const next = BP_TARGET_BANDS[index + 1];
    const ages = next
      ? `${band.fromAge}-${next.fromAge - 1}`
      : locale === "de"
        ? `ab ${band.fromAge}`
        : `${band.fromAge} and over`;
    return `${ages}: ${bpBandText(band.targets)}`;
  }).join(", ");
}

const RUNG_NAME: Record<PromptLocale, Record<string, string>> = {
  en: { optimal: "Optimal", normal: "normal", highNormal: "high-normal" },
  de: { optimal: "Optimal", normal: "normal", highNormal: "hochnormal" },
};

/** The category ladder as two prompt lines, below and from hypertension. */
export function bpLadderLines(locale: PromptLocale): [string, string] {
  // A grade starts where the rung below it ends: high-normal's edge is grade
  // 1's start, grade 2's edge grade 3's.
  const firstGrade = BP_LADDER.findIndex((rung) => rung.category === "grade1");
  const below = BP_LADDER.slice(0, firstGrade).map((rung, index) => {
    const name = RUNG_NAME[locale][rung.category];
    const prev = BP_LADDER[index - 1];
    return prev
      ? `${name} ${prev.sysBelow}-${rung.sysBelow - 1}/${prev.diaBelow}-${rung.diaBelow - 1}`
      : `${name} < ${rung.sysBelow}/${rung.diaBelow}`;
  });
  const [g1, g2, g3] = BP_LADDER.slice(firstGrade - 1).map(
    (rung) => `${rung.sysBelow}/${rung.diaBelow}`,
  );
  return [
    `${below.join(", ")}.`,
    locale === "de"
      ? `Hypertonie Grad 1 ab ${g1}, Grad 2 ab ${g2}, Grad 3 ab ${g3}.`
      : `Hypertension grade 1 from ${g1}, grade 2 from ${g2}, grade 3 from ${g3}.`,
  ];
}
