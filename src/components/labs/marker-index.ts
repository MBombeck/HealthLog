import { foldForMatch } from "@/lib/i18n/fold-for-match";
import {
  BIOMARKER_SUGGESTION_LIMIT,
  qualifiedNamesakes,
  type MarkerIndex,
} from "@/lib/labs/marker-name-match";

import type { BiomarkerDto } from "./types";

export interface MarkerSuggestionDto {
  biomarkerId: string;
  name: string;
  unit: string;
  matchKind: "catalog" | "similar";
}

/** A marker the person picked, from either part of the list. */
export type MarkerChoice = Pick<
  MarkerSuggestionDto,
  "biomarkerId" | "name" | "unit"
>;

/** The account's markers for a review: null while they load, or not read. */
export interface MarkerIndexRead {
  index: MarkerIndex | null;
  failed: boolean;
}

export const MARKERS_LOADING: MarkerIndexRead = { index: null, failed: false };

/**
 * The account's markers as the resolution reads them, from `GET
 * /api/biomarkers`: oldest first, as the server's index is ordered, so a tie
 * breaks the same way on both ends.
 */
export function markerIndexFromList(
  biomarkers: readonly BiomarkerDto[],
): MarkerIndex {
  const markers = biomarkers
    .map((m) => ({
      id: m.id,
      name: m.name,
      unit: m.unit,
      lowerBound: m.lowerBound,
      upperBound: m.upperBound,
      panel: m.panel,
      analyteKey: m.analyteKey,
      // Names and units are all a review matches on.
      unitChangedAt: null,
      hidden: m.hidden,
      createdAt: new Date(m.createdAt),
      units: m.units ?? [],
    }))
    .sort(
      (a, b) =>
        a.createdAt.getTime() - b.createdAt.getTime() ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  const aliases = biomarkers.flatMap((m) =>
    (m.aliases ?? []).map((name) => ({
      biomarkerId: m.id,
      name,
      nameFolded: foldForMatch(name.trim()),
    })),
  );
  return { markers, aliases };
}

/**
 * The two parts of the list for a search term: the suggestions, and the other
 * markers by name. A marker answers to its name and its aliases. A hidden one
 * is only listed for a term that finds it, so it is not minted a second time.
 */
export function markerChoices(
  index: MarkerIndex | null,
  suggestions: readonly MarkerSuggestionDto[],
  term: string,
): { suggested: MarkerChoice[]; own: MarkerChoice[] } {
  const needle = foldForMatch(term.trim());
  const finds = (id: string, name: string) =>
    !needle ||
    foldForMatch(name).includes(needle) ||
    (index?.aliases ?? []).some(
      (alias) => alias.biomarkerId === id && alias.nameFolded.includes(needle),
    );
  const taken = new Set(suggestions.map((s) => s.biomarkerId));
  return {
    suggested: suggestions.filter((s) => finds(s.biomarkerId, s.name)),
    own: (index?.markers ?? [])
      .filter(
        (m) =>
          !taken.has(m.id) &&
          (!m.hidden || needle !== "") &&
          finds(m.id, m.name),
      )
      .map((m) => ({ biomarkerId: m.id, name: m.name, unit: m.unit }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Other markers a printed name may mean as well, offered like the server's. */
export function namesakeSuggestions(
  index: MarkerIndex | null,
  name: string,
  matchedId: string,
): MarkerSuggestionDto[] {
  if (!index) return [];
  return qualifiedNamesakes(index, name, matchedId)
    .slice(0, BIOMARKER_SUGGESTION_LIMIT)
    .map((m) => ({
      biomarkerId: m.id,
      name: m.name,
      unit: m.unit,
      matchKind: "similar",
    }));
}

/** The marker an entry of the list stands for. */
export function markerChoiceById(
  index: MarkerIndex | null,
  suggestions: readonly MarkerSuggestionDto[],
  id: string,
): MarkerChoice | null {
  const marker = index?.markers.find((m) => m.id === id);
  return marker
    ? { biomarkerId: id, name: marker.name, unit: marker.unit }
    : (suggestions.find((s) => s.biomarkerId === id) ?? null);
}
