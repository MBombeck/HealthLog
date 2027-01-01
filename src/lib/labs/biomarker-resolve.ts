/**
 * Which of an account's markers a printed name belongs to.
 *
 * One lab writes "Alkaline Phosphatase", the next "Alk.P", and each spelling
 * used to become a marker of its own with half the history. Every path that
 * turns a name into a marker resolves it here, in one order:
 *
 *   1. `name`    the marker's own name, case and spacing aside;
 *   2. `alias`   a spelling the account attached to a marker (merged in,
 *                chosen at an import, or typed on the marker), folded;
 *   3. `catalog` a name the catalog knows for the same analyte as a marker of
 *                the account ("GPT" for a marker called "ALT"), when the
 *                reading's unit is that marker's or converts to it;
 *   4. nothing   the caller mints a marker, or the review offers suggestions.
 *
 * A unitless text result skips markers with units in steps 1 and 3, leaving
 * them as suggestions. Step 2 is the account's own decision and still wins.
 * Otherwise steps 1 and 2 win regardless of the unit; a unit that does not
 * fit is then refused by the write, exactly as it is for a marker picked by
 * hand. Step 3 is the app's guess, so it steps aside
 * for a unit it cannot reconcile and the reading keeps its own marker.
 *
 * The matching is pure over a {@link MarkerIndex} loaded once per request, so
 * the scan review, the commit and the document import cannot disagree about
 * the same name. Steps 1 and 2 and the name likeness need no catalog and live
 * in `./marker-name-match.ts`, which the scan review also runs on a name the
 * person retyped.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { foldForMatch } from "@/lib/i18n/fold-for-match";

import { catalogKeyForName, catalogNamesForKey } from "./analyte-match";
import {
  BIOMARKER_SUGGESTION_LIMIT,
  canAutoMatchMarker,
  preferred,
  resolveByOwnNames,
  similarMarkers,
  type IndexedAlias,
  type IndexedMarker,
  type MarkerIndex,
  type MarkerMatch,
  type MarkerReading,
} from "./marker-name-match";
import { convertLabValue } from "./unit-conversion/convert";
import { sameLabUnit } from "./unit-normalise";

export type { IndexedMarker, MarkerIndex } from "./marker-name-match";
export type BiomarkerSuggestionKind = "catalog" | "similar";

export interface MarkerSuggestion {
  biomarkerId: string;
  name: string;
  unit: string;
  matchKind: BiomarkerSuggestionKind;
}

const MARKER_SELECT = {
  id: true,
  name: true,
  unit: true,
  lowerBound: true,
  upperBound: true,
  panel: true,
  analyteKey: true,
  unitChangedAt: true,
  hidden: true,
  createdAt: true,
  units: {
    select: { unit: true, factor: true },
    orderBy: { createdAt: "asc" },
  },
} as const;

/** Every marker and alias of the account, for {@link resolveInIndex}. */
export async function loadMarkerIndex(
  client: Pick<PrismaClient, "biomarker" | "biomarkerAlias">,
  userId: string,
): Promise<MarkerIndex> {
  const [markers, aliases] = await Promise.all([
    client.biomarker.findMany({
      where: { userId },
      select: MARKER_SELECT,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    client.biomarkerAlias.findMany({
      where: { userId },
      select: { biomarkerId: true, name: true, nameFolded: true },
    }),
  ]);
  return {
    markers,
    // Folded afresh: a row written before "ı" and "i" folded to one letter
    // still holds the old key, and the name must go on resolving.
    aliases: aliases.map((alias) => ({
      ...alias,
      nameFolded: foldForMatch(alias.name).slice(0, 120),
    })),
  };
}

/** Add a marker minted after the index was loaded, so later rows see it. */
export function addToIndex(index: MarkerIndex, marker: IndexedMarker): void {
  if (index.markers.some((m) => m.id === marker.id)) return;
  (index.markers as IndexedMarker[]).push(marker);
}

/** Record an alias written after the index was loaded. */
export function addAliasToIndex(
  index: MarkerIndex,
  biomarkerId: string,
  name: string,
): void {
  const nameFolded = foldForMatch(name.trim());
  const list = index.aliases as IndexedAlias[];
  const at = list.findIndex((a) => a.nameFolded === nameFolded);
  const entry = { biomarkerId, name: name.trim(), nameFolded };
  if (at >= 0) list[at] = entry;
  else list.push(entry);
}

/** The catalog analytes a marker answers to: through its name and its aliases. */
export function markerCatalogKeys(
  index: MarkerIndex,
  marker: IndexedMarker,
): Set<string> {
  const keys = new Set<string>();
  const own = catalogKeyForName(marker.name) ?? marker.analyteKey;
  if (own) keys.add(own);
  for (const alias of index.aliases) {
    if (alias.biomarkerId !== marker.id) continue;
    const key = catalogKeyForName(alias.name);
    if (key) keys.add(key);
  }
  return keys;
}

/**
 * Whether a reading stated in `unit` can be stored under the marker: the same
 * unit, one the person added to the marker with a factor, or one the
 * conversion moves into it. No unit (a qualitative reading,
 * or none stated) always fits.
 *
 * A marker with an empty unit takes any unit: it was minted from a text
 * result and no number has chosen its unit yet, so the first numeric reading
 * gives it one when it is written (`adoptFirstNumericUnit` in
 * `./reading-conversion.ts`). The write stays the authority: should the marker
 * hold a number after all, the write refuses the reading as
 * `marker_unit_unset`.
 */
export function unitFitsMarker(
  marker: Pick<IndexedMarker, "unit" | "analyteKey" | "units">,
  unit: string | null | undefined,
  analyteKey: string | null,
): boolean {
  if (unit === null || unit === undefined || unit.trim() === "") return true;
  if (marker.unit.trim() === "") return true;
  if (sameLabUnit(unit, marker.unit)) return true;
  return convertLabValue({
    analyteKey: marker.analyteKey ?? analyteKey,
    value: 1,
    from: unit,
    to: marker.unit,
    markerUnits: marker.units,
  }).ok;
}

/**
 * The marker a printed name resolves to, and how; null when nothing does.
 * `unit` is the unit the reading states, used only by the catalog step.
 * `options.catalogKey` names the catalog analyte when the source says which
 * one it is (a LOINC code on a FHIR result): the catalog step then uses it in
 * place of the analyte the name alone would suggest. The account's own names
 * and aliases still win first, subject to the unitless-text guard on names.
 * `options.resultKind` carries that guard's context; read-only name lookups
 * omit it because they have no reading to classify.
 */
export function resolveInIndex(
  index: MarkerIndex,
  rawName: string,
  unit?: string | null,
  options: { catalogKey?: string | null } & Pick<
    MarkerReading,
    "resultKind"
  > = {},
): MarkerMatch | null {
  const name = rawName.trim();
  if (!name) return null;

  // 1. and 2. The marker's own name, then an alias of the account.
  const reading = { unit, resultKind: options.resultKind };
  const own = resolveByOwnNames(index, name, reading);
  if (own) return own;

  // 3. The catalog: a marker of the same analyte that can take the unit.
  const key = options.catalogKey ?? catalogKeyForName(name);
  if (key) {
    const candidates = index.markers.filter(
      (m) =>
        canAutoMatchMarker(m, reading) &&
        markerCatalogKeys(index, m).has(key) &&
        unitFitsMarker(m, unit, key),
    );
    const marker = preferred(candidates);
    if (marker) return { marker, matchKind: "catalog" };
  }

  return null;
}

/**
 * Up to three markers a review row offers for a name nothing resolved:
 * first the markers of the same catalog analyte (their unit kept the catalog
 * step from taking them), then the markers whose name, aliases or catalog
 * names are most alike. Hidden markers are not offered.
 */
export function suggestInIndex(
  index: MarkerIndex,
  rawName: string,
  limit = BIOMARKER_SUGGESTION_LIMIT,
): MarkerSuggestion[] {
  const name = rawName.trim();
  if (!name) return [];
  const out: MarkerSuggestion[] = [];
  const taken = new Set<string>();
  const visible = index.markers.filter((m) => !m.hidden);

  const key = catalogKeyForName(name);
  if (key) {
    for (const marker of visible) {
      if (out.length >= limit) break;
      if (!markerCatalogKeys(index, marker).has(key)) continue;
      out.push(toSuggestion(marker, "catalog"));
      taken.add(marker.id);
    }
  }

  const similar = similarMarkers(index, name, {
    exclude: taken,
    extraNames: (marker) =>
      [...markerCatalogKeys(index, marker)].flatMap((k) =>
        catalogNamesForKey(k),
      ),
  });
  for (const marker of similar) {
    if (out.length >= limit) break;
    out.push(toSuggestion(marker, "similar"));
  }
  return out;
}

function toSuggestion(
  marker: IndexedMarker,
  matchKind: BiomarkerSuggestionKind,
): MarkerSuggestion {
  return {
    biomarkerId: marker.id,
    name: marker.name,
    unit: marker.unit,
    matchKind,
  };
}

/**
 * Resolution and suggestions for one name, as the review rows carry them:
 * the matched marker and how, or none and up to three to choose from.
 */
export function matchForReview(
  index: MarkerIndex,
  name: string,
  unit?: string | null,
  options: Pick<MarkerReading, "resultKind"> = {},
): {
  match: MarkerMatch | null;
  suggestions: MarkerSuggestion[];
} {
  const match = resolveInIndex(index, name, unit, options);
  return {
    match,
    suggestions: match ? [] : suggestInIndex(index, name),
  };
}

/**
 * The marker a name asked for on a read path (MCP `get_labs`, the
 * `healthlog://lab/{analyte}` resource) resolves to: its name, an alias or a
 * catalog abbreviation, with no unit to weigh. Null when nothing resolves;
 * the caller then keeps its own text match.
 */
export async function resolveMarkerForRead(
  userId: string,
  name: string,
): Promise<{ id: string; name: string } | null> {
  const index = await loadMarkerIndex(prisma, userId);
  const match = resolveInIndex(index, name);
  return match ? { id: match.marker.id, name: match.marker.name } : null;
}
