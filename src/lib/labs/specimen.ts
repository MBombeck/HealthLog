/**
 * The specimen a lab name states: "pH (Urin)", "Urine pH" and "U-pH" are all
 * urine, "pH" states none.
 *
 * A marker that names its specimen may not learn a printed name that leaves it
 * out (`rememberImportAlias`): as a spelling, "pH" would send the next report's
 * blood value to the urine marker. The printed name counts as stating the
 * specimen in any language the app ships, not only in the marker's own words.
 *
 * Whole words, so uric acid ("Harnsäure", "kwas moczowy") and urea
 * ("Harnstoff") are no urine. `parts` adds what opens a compound
 * ("Urinkreatinin") and the Han and Hangul names, which print no word
 * boundaries; it is matched against the folded name with a space at both ends.
 */
import { foldForMatch } from "@/lib/i18n/fold-for-match";

type Specimen =
  "blood" | "urine" | "stool" | "saliva" | "csf" | "semen" | "sweat";

const TERMS: Record<Specimen, { words: string; parts: RegExp }> = {
  // Serum and plasma are blood: a report says one, a marker the other.
  blood: {
    words:
      "blood, blut, vollblut, plasma, sang, sanguin, sanguine, serique, plasmatique, sangre, sanguineo, sanguinea, suero, serico, serica, plasmatico, plasmatica, sangue, siero, sierico, sierica, soro, bloed, krew, krwi, surowica, surowicy, osocze, osoczu, osocza, кровь, крови, сыворотка, сыворотке, сыворотки, плазма, плазме, плазмы, i s",
    parts: / serum|血清|血浆|血液|全血|혈액|혈청|혈장|혈중/u,
  },
  urine: {
    words:
      "sammelurin, spontanurin, morgenurin, harn, sammelharn, spontanharn, morgenharn, orina, mocz, moczu, моча, моче, мочи, 요",
    // Uric acid is "urinezuur" in Dutch and "尿酸" in Chinese, urea "尿素"; a
    // lone U counts at either end only, since "A u. B" is German for "and".
    parts:
      /^ u | u $| urin(?!ez)| harn(?:status|sediment|zucker|eiwei|protein|glu|kreatinin|albumin|ph)|尿(?![素苷病]|酸(?!碱)|嘧啶|激酶)|소변|요(?=당|단백|비중|잠혈|케톤|검사|크레아티닌|알부민)/u,
  },
  stool: {
    words:
      "stool, feces, faeces, fecal, faecal, fäkal, selles, fécale, heces, feci, fezes, ontlasting, kał, kału, kale, stolec, stolcu, кал, кале, кала",
    parts: / stuhl|粪|大便|대변|분변/u,
  },
  saliva: {
    words:
      "saliva, salivary, salive, salivaire, salivar, salivare, speeksel, ślina, ślinie, śliny, слюна, слюне, слюны",
    parts: / speichel|唾液|타액/u,
  },
  csf: {
    words:
      "lcr, cerebrospinal, céphalorachidien, céphalo rachidien, cefalorraquídeo, cefalorachidiano, hersenvocht, mózgowo rdzeniowy, mózgowo rdzeniowym, ликвор, ликворе, спинномозговая, спинномозговой",
    // G-CSF and GM-CSF are growth factors measured in blood.
    parts: /(?<! g| gm| m) csf | liquor|脑脊液|뇌척수액/u,
  },
  semen: {
    words:
      "semen, seminal, seminale, sperma, sperme, esperma, ejakulat, ejaculate, éjaculat, nasienie, nasieniu, сперма, сперме, эякулят, эякуляте",
    parts: /精液|정액/u,
  },
  sweat: {
    words:
      "sweat, schweiß, schweiss, sueur, sudor, sudore, suor, zweet, pocie, пот, поте",
    parts: /汗液|땀/u,
  },
};

const MATCHERS = Object.entries(TERMS).map(([specimen, { words, parts }]) => ({
  specimen,
  words: words.split(",").map((word) => ` ${foldForMatch(word)} `),
  parts,
}));

/** Blood as the thing counted, not as the specimen. */
const BLOOD_CELLS = / blood(?= cells? | count )/gu;

function specimensIn(name: string): Set<string> {
  const text = ` ${foldForMatch(name)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `.replace(BLOOD_CELLS, "");
  const found = new Set(
    MATCHERS.filter(
      ({ words, parts }) =>
        parts.test(text) || words.some((word) => text.includes(word)),
    ).map(({ specimen }) => specimen),
  );
  // "Occult blood (stool)": the blood is what is looked for.
  if (found.size > 1) found.delete("blood");
  return found;
}

/** Whether `markerName` names a specimen that `printedName` leaves out. */
export function leavesSpecimenOut(
  markerName: string,
  printedName: string,
): boolean {
  const printed = specimensIn(printedName);
  return [...specimensIn(markerName)].some((s) => !printed.has(s));
}
