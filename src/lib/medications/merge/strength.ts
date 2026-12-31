/**
 * What an Apple Health medication and one the person tracks say about their
 * strength and form (#2247). Used to open the picker on the right one, to
 * say when the two differ, and to keep the amount of a dose: a dose without
 * an amount of its own means "one of this medication", which is another
 * amount under a medication of another strength.
 */
export interface MedicationFacts {
  name: string;
  dose: string;
  deliveryForm: string;
  rxNormCode: string | null;
  atcCode: string | null;
}

export const FACTS_SELECT = {
  name: true,
  dose: true,
  deliveryForm: true,
  rxNormCode: true,
  atcCode: true,
} as const;

type Named = Pick<MedicationFacts, "name" | "dose">;

/** One amount with a unit; not the second half of "5/160 mg". */
const MEASURE =
  /(?<![\p{L}\d.,/])(\d+(?:[.,]\d+)?)\s*(mg|g|µg|μg|mcg|ug|ml|iu|ie|i\.\s?e\.)(?![\p{L}\d/])/giu;
const IN_MG: Record<string, number> = {
  g: 1000,
  mg: 1,
  µg: 0.001,
  μg: 0.001,
  mcg: 0.001,
  ug: 0.001,
};

/** The only amount a text names, or null. */
function measureIn(text: string): { text: string; key: string } | null {
  const all = [...text.matchAll(MEASURE)];
  if (all.length !== 1) return null;
  const [whole, amount, unit] = all[0]!;
  const value = Number(amount!.replace(",", "."));
  const name = unit!.toLowerCase();
  const inMg = IN_MG[name];
  return {
    text: whole.trim(),
    key:
      inMg !== undefined
        ? `${Number((value * inMg).toPrecision(12))} mg`
        : `${value} ${name === "ml" ? "ml" : "iu"}`,
  };
}

const measureOf = (med: Named) => measureIn(med.dose) ?? measureIn(med.name);
const plain = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
const unitOf = (key: string) => key.split(" ")[1];

/**
 * The amount one dose of `from` is, when `into` does not say the same; null
 * when it does, or when `from` names none (the app sends "—" then).
 */
export function impliedDose(from: Named, into: Named): string | null {
  const measure = measureOf(from);
  const own = /\d/.test(from.dose) ? from.dose.trim() : (measure?.text ?? null);
  if (own === null || plain(own) === plain(into.dose)) return null;
  return measure && measure.key === measureOf(into)?.key ? null : own;
}

/** Both say what they are, and it is not the same strength or form. */
export function factsDiffer(
  a: Pick<MedicationFacts, "name" | "dose" | "deliveryForm">,
  b: Pick<MedicationFacts, "name" | "dose" | "deliveryForm">,
): boolean {
  const [ma, mb] = [measureOf(a), measureOf(b)];
  const strength =
    ma !== null &&
    mb !== null &&
    unitOf(ma.key) === unitOf(mb.key) &&
    ma.key !== mb.key;
  const form =
    a.deliveryForm !== b.deliveryForm &&
    a.deliveryForm !== "OTHER" &&
    b.deliveryForm !== "OTHER";
  return strength || form;
}

const bareName = (name: string) =>
  name
    .replace(MEASURE, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N},.]+/gu, " ")
    .trim();

/** The same drug code or the whole name, and nothing that says otherwise. */
export function looksLikeSame(a: MedicationFacts, b: MedicationFacts): boolean {
  if (factsDiffer(a, b)) return false;
  let coded = false;
  for (const code of ["rxNormCode", "atcCode"] as const) {
    if (a[code] === null || b[code] === null) continue;
    if (a[code] !== b[code]) return false;
    coded = true;
  }
  const name = bareName(a.name);
  return coded || (name !== "" && name === bareName(b.name));
}

interface DoseDetails {
  doseTaken?: string | null;
  injectionSite?: string | null;
}

/** Both records name an amount or a site, and not the same: two doses. */
export function detailsConflict(a: DoseDetails, b: DoseDetails): boolean {
  const amounts =
    a.doseTaken != null &&
    b.doseTaken != null &&
    plain(a.doseTaken) !== plain(b.doseTaken);
  const sites =
    a.injectionSite != null &&
    b.injectionSite != null &&
    a.injectionSite !== b.injectionSite;
  return amounts || sites;
}
