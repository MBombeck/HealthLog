/**
 * The part of marker resolution that reads only the account's own names.
 *
 * `./biomarker-resolve.ts` resolves a printed name in three steps; the first
 * two (the marker's own name, then an alias of the account) and the name
 * similarity behind the suggestions need nothing but the account's markers
 * and aliases. They live here, free of the database and of the catalog, so
 * the scan review can follow a name the person retyped with the very rule the
 * commit applies, instead of showing what the scan found for the old one.
 *
 * Client-safe: imports only the folds, the specimen words and a type.
 */
import { foldForMatch } from "@/lib/i18n/fold-for-match";

import { leavesSpecimenOut } from "./specimen";

import type { MarkerUnitFactor } from "./unit-conversion/convert";
import { lowerForMatch } from "@/lib/i18n/turkish-i";

export type BiomarkerMatchKind = "name" | "alias" | "catalog";

export interface MarkerReading {
  resultKind?: "numeric" | "qualitative";
  unit?: string | null;
}

/** "<0.5", "≥ 90 %": a measurement past what the method can count. */
const BOUNDED_NUMBER = /^(?:<=|>=|[<>≤≥])\s*\d/u;

/**
 * What a reading says about its marker. A bound is stored as text, but it is
 * the same measurement as the numbers of its marker; "Negative" may be another
 * test that prints the same name.
 */
export function readingKind(
  valueText: string | null | undefined,
): NonNullable<MarkerReading["resultKind"]> {
  return valueText == null || BOUNDED_NUMBER.test(valueText.trim())
    ? "numeric"
    : "qualitative";
}

/** Unitless text is only a suggestion for a marker tracked in a numeric unit. */
export function canAutoMatchMarker(
  marker: Pick<IndexedMarker, "unit">,
  reading: MarkerReading,
): boolean {
  return !(
    reading.resultKind === "qualitative" &&
    !reading.unit?.trim() &&
    marker.unit.trim() !== ""
  );
}

export interface IndexedMarker {
  id: string;
  name: string;
  unit: string;
  lowerBound: number | null;
  upperBound: number | null;
  panel: string | null;
  analyteKey: string | null;
  unitChangedAt: Date | null;
  hidden: boolean;
  createdAt: Date;
  /** The units the person added to the marker. */
  units: readonly MarkerUnitFactor[];
}

export interface IndexedAlias {
  biomarkerId: string;
  name: string;
  nameFolded: string;
}

/** Markers in creation order (oldest first), as a tie is broken. */
export interface MarkerIndex {
  markers: readonly IndexedMarker[];
  aliases: readonly IndexedAlias[];
}

export interface MarkerMatch {
  marker: IndexedMarker;
  matchKind: BiomarkerMatchKind;
}

/** Visible before hidden, then the oldest: the order a tie is broken in. */
export function preferred(candidates: IndexedMarker[]): IndexedMarker | null {
  if (candidates.length === 0) return null;
  const visible = candidates.filter((m) => !m.hidden);
  return (visible.length > 0 ? visible : candidates)[0] ?? null;
}

/**
 * Steps 1 and 2 of the resolution: the marker's own name, then an alias.
 * An exact spelling wins over one that differs in case, which wins over one
 * that differs only in punctuation and spacing, and that last one only when
 * it names a single marker. Unitless text skips markers with units in the
 * name step; account aliases remain explicit decisions and still win.
 */
export function resolveByOwnNames(
  index: MarkerIndex,
  rawName: string,
  reading: MarkerReading = {},
): MarkerMatch | null {
  const name = rawName.trim();
  if (!name) return null;

  const candidates = index.markers.filter((m) =>
    canAutoMatchMarker(m, reading),
  );
  const exact = candidates.find((m) => m.name === name);
  if (exact) return { marker: exact, matchKind: "name" };
  const lower = lowerForMatch(name);
  const caseless = preferred(
    candidates.filter((m) => lowerForMatch(m.name.trim()) === lower),
  );
  if (caseless) return { marker: caseless, matchKind: "name" };
  const folded = foldForMatch(name);
  const byFold = candidates.filter((m) => foldForMatch(m.name) === folded);
  if (byFold.length === 1) return { marker: byFold[0], matchKind: "name" };

  const alias = index.aliases.find((a) => a.nameFolded === folded);
  if (alias) {
    const marker = index.markers.find((m) => m.id === alias.biomarkerId);
    if (marker) return { marker, matchKind: "alias" };
  }
  return null;
}

/** Folded, without dots, commas or parentheses, for the similarity. */
function loose(raw: string): string {
  return foldForMatch(raw)
    .replace(/[.,()[\]]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

function bigrams(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length - 1; i++) out.push(text.slice(i, i + 2));
  return out;
}

/** Sørensen-Dice over character bigrams, 0..1. */
export function diceSimilarity(a: string, b: string): number {
  const x = bigrams(a);
  const y = bigrams(b);
  if (x.length === 0 || y.length === 0) return a === b && a !== "" ? 1 : 0;
  const counts = new Map<string, number>();
  for (const g of y) counts.set(g, (counts.get(g) ?? 0) + 1);
  let shared = 0;
  for (const g of x) {
    const n = counts.get(g) ?? 0;
    if (n > 0) {
      shared += 1;
      counts.set(g, n - 1);
    }
  }
  return (2 * shared) / (x.length + y.length);
}

/**
 * Every word of the shorter name, in order, is a word of the longer (`whole`)
 * or the start of one ("alk phos" against "alkaline phosphatase").
 */
function wordsWithin(short: string, long: string, whole: boolean): boolean {
  const s = short.split(" ").filter(Boolean);
  const l = long.split(" ").filter(Boolean);
  if (s.length === 0 || s.length > l.length) return false;
  let j = 0;
  for (const word of s) {
    while (j < l.length && !(whole ? l[j] === word : l[j].startsWith(word))) {
      j++;
    }
    if (j === l.length) return false;
    j++;
  }
  return true;
}

/**
 * How alike two names are, 0..1. A name whose words all stand in the other
 * ("pH" in "Urin-pH") scores above one that only abbreviates it ("pH" against
 * "Phosphat"), so a short name ranks the markers that carry it first.
 */
export function nameSimilarity(a: string, b: string): number {
  const x = loose(a);
  const y = loose(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const [shorter, longer] = x.length <= y.length ? [x, y] : [y, x];
  const words = wordsWithin(shorter, longer, true)
    ? 0.9
    : wordsWithin(shorter, longer, false)
      ? 0.8
      : 0;
  return Math.max(words, diceSimilarity(x, y));
}

/** Names that are written without word boundaries. */
const HAN_OR_HANGUL = /[\p{Script=Han}\p{Script=Hangul}]/u;

/**
 * Whether `other` is the name with something added: every word of it and more
 * ("Bilirubin direkt" for "Bilirubin", "pH (urine)" for "pH"), or a compound
 * that ends in it and names a specimen the name leaves out ("Urinkreatinin"
 * for "Kreatinin", "尿蛋白" for "蛋白"). `other` is then narrower than the name.
 */
export function addsToName(name: string, other: string): boolean {
  const x = loose(name);
  const y = loose(other);
  if (!x || x === y) return false;
  if (wordsWithin(x, y, true)) return true;
  const within = HAN_OR_HANGUL.test(x)
    ? y.includes(x)
    : `${y} `.includes(`${x} `);
  return within && leavesSpecimenOut(other, name);
}

/**
 * The other visible markers that carry a printed name with something added
 * ({@link addsToName}): "pH (urine)" for "pH". The report does not say which
 * of them it means, so a match on the shorter name is worth a choice; an
 * unambiguous one is not.
 */
export function qualifiedNamesakes(
  index: MarkerIndex,
  rawName: string,
  matchedId: string,
): IndexedMarker[] {
  return index.markers.filter(
    (marker) =>
      marker.id !== matchedId &&
      !marker.hidden &&
      (addsToName(rawName, marker.name) ||
        index.aliases.some(
          (a) => a.biomarkerId === marker.id && addsToName(rawName, a.name),
        )),
  );
}

/** Most suggestions a review row offers. */
export const BIOMARKER_SUGGESTION_LIMIT = 3;

/** Below this a marker is not offered as similar. */
export const SIMILARITY_FLOOR = 0.5;

/**
 * The abbreviation a report prints after the full name, "(RDW)" in "Red cell
 * distribution width (RDW)": written in capitals and digits, so a specimen or
 * a qualifier such as "(Urin)" or "(gesamt)" is never read as the analyte.
 */
export function glossedAbbreviation(name: string): string | null {
  const glossed = /^.+?\s*\(([^()]+)\)\s*$/u.exec(name.trim());
  const gloss = glossed?.[1].trim() ?? "";
  return /^[A-Z][A-Z0-9-]{1,9}$/u.test(gloss) ? gloss : null;
}

/**
 * A glossed abbreviation against a marker name: the same name, or a word of
 * it ("RDW" in "RDW-CV"). Never a mere prefix or a likeness, which a two-letter
 * abbreviation would find in half the panel.
 */
function abbreviationSimilarity(abbreviation: string, name: string): number {
  const x = loose(abbreviation);
  const y = loose(name);
  if (!x || !y) return 0;
  if (x === y) return 1;
  return wordsWithin(x, y, true) ? 0.9 : 0;
}

/**
 * The visible markers whose names are alike to a printed name, best first.
 * A marker answers through its name, its aliases and `extraNames` (the
 * catalog's names for it, on the server); the printed name through itself and
 * the abbreviation it glosses, read as a whole word only.
 */
export function similarMarkers(
  index: MarkerIndex,
  rawName: string,
  options: {
    exclude?: ReadonlySet<string>;
    extraNames?: (marker: IndexedMarker) => readonly string[];
  } = {},
): IndexedMarker[] {
  const name = rawName.trim();
  if (!name) return [];
  const abbreviation = glossedAbbreviation(name);

  const scored: Array<{ marker: IndexedMarker; score: number }> = [];
  for (const marker of index.markers) {
    if (marker.hidden || options.exclude?.has(marker.id)) continue;
    const names = [marker.name];
    for (const alias of index.aliases) {
      if (alias.biomarkerId === marker.id) names.push(alias.name);
    }
    names.push(...(options.extraNames?.(marker) ?? []));
    let score = 0;
    for (const candidate of names) {
      score = Math.max(
        score,
        nameSimilarity(name, candidate),
        abbreviation ? abbreviationSimilarity(abbreviation, candidate) : 0,
      );
    }
    if (score >= SIMILARITY_FLOOR) scored.push({ marker, score });
  }
  scored.sort(
    (a, b) => b.score - a.score || a.marker.name.localeCompare(b.marker.name),
  );
  return scored.map((s) => s.marker);
}
