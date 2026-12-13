/**
 * Which of the account's lab markers a Coach question names.
 *
 * A provider that cannot call tools (a local OpenAI-compatible server) never
 * reaches `get_labs`, so a marker's history only reaches it when the server
 * reads the question for it. This finds the markers the message names, by any
 * of the names the account and the catalog know them by: the marker's own
 * name, the parts of a name with a gloss ("ALT (GPT)" is "ALT" and "GPT"), an
 * alias of the account, and every catalog name of the same analyte, in every
 * language the catalog ships ("Alanine aminotransferase", "GPT").
 *
 * Both sides are folded the same way (`foldForMatch`, every character that is
 * not a letter or a digit read as a space) and a name only matches as whole
 * words, so "ALT" does not match inside "Salt". A short name of letters only
 * ("ALT", "GGT", "Na") is a common word in some language ("alt" is German for
 * "old"), so it matches only when the question writes it with a capital
 * letter, as a lab abbreviation is written.
 *
 * The matching (`labMarkersNamedIn`) is pure over a {@link MarkerIndex}.
 */
import { prisma } from "@/lib/db";
import { foldForMatch } from "@/lib/i18n/fold-for-match";
import { catalogNamesForKey } from "@/lib/labs/analyte-match";
import {
  loadMarkerIndex,
  markerCatalogKeys,
  type IndexedMarker,
  type MarkerIndex,
} from "@/lib/labs/biomarker-resolve";
import { isModuleEnabled } from "@/lib/modules/gate";

import type { CoachHistoryReach } from "./history-reach";
import { buildLabsSnapshotBlock, type CoachLabsBlock } from "./labs-snapshot";

/** Most markers one question pulls a history for. */
const MAX_ASKED_LAB_MARKERS = 3;

/** A name this short and of letters only must be written with a capital. */
const SHORT_NAME_CHARS = 3;

/** Folded, every non-letter, non-digit a space, padded for whole-word search. */
function words(raw: string): string {
  const folded = foldForMatch(raw)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return folded ? ` ${folded} ` : "";
}

/** The names one marker answers to, as written where the casing is known. */
function namesOf(index: MarkerIndex, marker: IndexedMarker): string[] {
  const names = [marker.name];
  const glossed = /^(.+?)\s*\(([^()]+)\)\s*$/u.exec(marker.name.trim());
  if (glossed) names.push(glossed[1], glossed[2]);
  for (const alias of index.aliases) {
    if (alias.biomarkerId === marker.id) names.push(alias.name);
  }
  for (const key of markerCatalogKeys(index, marker)) {
    names.push(...catalogNamesForKey(key));
  }
  return names;
}

/** Where in the folded message a name stands as whole words, or -1. */
function positionOf(
  name: string,
  folded: string,
  capitalised: ReadonlySet<string>,
): number {
  const needle = words(name);
  if (!needle) return -1;
  const bare = needle.trim();
  if (bare.length <= SHORT_NAME_CHARS && /^\p{L}+$/u.test(bare)) {
    if (!capitalised.has(bare)) return -1;
  }
  return folded.indexOf(needle);
}

/**
 * The markers the message names, in the order it names them, at most
 * {@link MAX_ASKED_LAB_MARKERS}. Hidden markers are left out.
 */
export function labMarkersNamedIn(
  index: MarkerIndex,
  message: string,
): IndexedMarker[] {
  const folded = words(message);
  if (!folded) return [];
  // The message's words that carry a capital letter, folded.
  const capitalised = new Set(
    message
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => /\p{Lu}/u.test(word))
      .map((word) => foldForMatch(word)),
  );
  const found: Array<{ marker: IndexedMarker; at: number }> = [];
  for (const marker of index.markers) {
    if (marker.hidden) continue;
    let at = -1;
    for (const name of namesOf(index, marker)) {
      const position = positionOf(name, folded, capitalised);
      if (position >= 0 && (at < 0 || position < at)) at = position;
    }
    if (at >= 0) found.push({ marker, at });
  }
  found.sort(
    (a, b) => a.at - b.at || a.marker.name.localeCompare(b.marker.name),
  );
  return found.slice(0, MAX_ASKED_LAB_MARKERS).map((entry) => entry.marker);
}

/**
 * The markers a question names with their history, shaped like a named
 * `get_labs` read, or `null` when it names none (or the labs module is off).
 * The no-tools Coach path carries it beside the snapshot as `labsAsked`.
 */
export async function readLabsNamedIn(
  userId: string,
  message: string,
  reach: CoachHistoryReach,
  now: Date = new Date(),
): Promise<CoachLabsBlock | null> {
  if (!message.trim()) return null;
  if (!(await isModuleEnabled(userId, "labs"))) return null;
  const index = await loadMarkerIndex(prisma, userId);
  const markers = labMarkersNamedIn(index, message);
  if (markers.length === 0) return null;
  return buildLabsSnapshotBlock(userId, now, reach, {
    biomarkerIds: markers.map((marker) => marker.id),
  });
}
