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
 * words, so "ALT" does not match inside "Salt". The matching is strict, and
 * refuses rather than guesses:
 *  - A gloss is a name of the marker only when it names the same analyte
 *    ("ALT (GPT)"). A neutral qualifier ("Bilirubin (Total)", "Calcium
 *    (Serum)") is not a name at all, so "total" finds nothing; it only lets
 *    the part before it stand alone. Any other gloss ("Calcium (ionisiert)")
 *    names a different measurement, and only the whole name matches.
 *  - A short name of letters only ("ALT", "Na") is a common word in some
 *    language ("alt" is German for "old"), so it matches only when the
 *    question writes it in capitals, or exactly as the account writes it,
 *    and never with a number attached ("GPT-4" is not the liver enzyme).
 *  - Where one marker's name covers a longer stretch of the question than
 *    another's ("HDL cholesterol" against "cholesterol"), the longer one wins.
 *  - Where two markers answer to the same stretch of the question equally,
 *    neither is taken.
 *
 * The matching (`labMarkersNamedIn`) is pure over a {@link MarkerIndex}.
 */
import { prisma } from "@/lib/db";
import { isModuleEnabled } from "@/lib/modules/gate";
import { foldForMatch } from "@/lib/i18n/fold-for-match";
import {
  catalogKeyForName,
  catalogNamesForKey,
  isNeutralGloss,
} from "@/lib/labs/analyte-match";
import {
  loadMarkerIndex,
  markerCatalogKeys,
  type IndexedMarker,
  type MarkerIndex,
} from "@/lib/labs/biomarker-resolve";

import type { CoachHistoryReach } from "./history-reach";
import { buildLabsSnapshotBlock, type CoachLabsBlock } from "./labs-snapshot";

/** Most markers one question pulls a history for. */
const MAX_ASKED_LAB_MARKERS = 3;

/** A name this short and of letters only must be written in capitals. */
const SHORT_NAME_CHARS = 3;

/** The folded words of a text, every non-letter, non-digit a break. */
function foldedWords(raw: string): string[] {
  return foldForMatch(raw)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * One word of the question: folded for matching, as written for casing.
 * `numbered` marks a word with a number hyphened on ("GPT-4"), which names
 * something else and is never a short marker name.
 */
interface QuestionWord {
  folded: string;
  written: string;
  numbered: boolean;
}

function questionWords(message: string): QuestionWord[] {
  const out: QuestionWord[] = [];
  // Words and the separators between them, alternating.
  const parts = message.split(/([^\p{L}\p{N}]+)/u);
  for (let i = 0; i < parts.length; i += 2) {
    const written = parts[i];
    const numbered =
      /^[-\u2010\u2011]$/u.test(parts[i + 1] ?? "") &&
      /^\p{N}/u.test(parts[i + 2] ?? "");
    for (const folded of foldedWords(written)) {
      out.push({ folded, written, numbered });
    }
  }
  return out;
}

/**
 * One name a marker answers to. `written` is the name as the account writes
 * it, or null for a catalog name (stored folded); `own` marks the account's
 * own names (the marker's name, its glossed parts, an alias), which win a tie
 * against a catalog name.
 */
interface MarkerName {
  words: string[];
  written: string | null;
  own: boolean;
}

function nameOf(text: string, own: boolean, cased: boolean): MarkerName {
  return { words: foldedWords(text), written: cased ? text.trim() : null, own };
}

/** The names one marker answers to. */
function namesOf(index: MarkerIndex, marker: IndexedMarker): MarkerName[] {
  const names = [nameOf(marker.name, true, true)];
  const glossed = /^(.+?)\s*\(([^()]+)\)\s*$/u.exec(marker.name.trim());
  if (glossed) {
    const [, outer, gloss] = glossed;
    if (isNeutralGloss(gloss)) {
      names.push(nameOf(outer, true, true));
    } else {
      const key = catalogKeyForName(outer);
      if (key && catalogKeyForName(gloss) === key) {
        names.push(nameOf(outer, true, true), nameOf(gloss, true, true));
      }
    }
  }
  for (const alias of index.aliases) {
    if (alias.biomarkerId === marker.id)
      names.push(nameOf(alias.name, true, true));
  }
  for (const key of markerCatalogKeys(index, marker)) {
    for (const name of catalogNamesForKey(key)) {
      names.push(nameOf(name, false, false));
    }
  }
  return names;
}

/** Whether a question word may stand for a short name, by its casing. */
function casingFits(word: QuestionWord, name: MarkerName): boolean {
  const { written } = word;
  if (/\p{Lu}/u.test(written) && written === written.toUpperCase()) {
    return true;
  }
  return name.written !== null && written === name.written;
}

/** Where a name stands in the question, as word spans [start, end). */
function spansOf(
  name: MarkerName,
  question: QuestionWord[],
): Array<[number, number]> {
  const length = name.words.length;
  if (length === 0) return [];
  const short =
    length === 1 &&
    name.words[0].length <= SHORT_NAME_CHARS &&
    /^\p{L}+$/u.test(name.words[0]);
  const spans: Array<[number, number]> = [];
  for (let start = 0; start + length <= question.length; start += 1) {
    let fits = true;
    for (let i = 0; i < length && fits; i += 1) {
      fits = question[start + i].folded === name.words[i];
    }
    if (
      fits &&
      short &&
      (question[start].numbered || !casingFits(question[start], name))
    ) {
      fits = false;
    }
    if (fits) spans.push([start, start + length]);
  }
  return spans;
}

interface Hit {
  marker: IndexedMarker;
  start: number;
  end: number;
  own: boolean;
}

/**
 * Every marker the message names, in the order it names them. Hidden markers
 * are left out, and so is a marker whose every mention is covered by a longer
 * name of another marker or claimed alike by another marker.
 */
function markersNamedIn(index: MarkerIndex, message: string): IndexedMarker[] {
  const question = questionWords(message);
  if (question.length === 0) return [];
  const hits: Hit[] = [];
  for (const marker of index.markers) {
    if (marker.hidden) continue;
    for (const name of namesOf(index, marker)) {
      for (const [start, end] of spansOf(name, question)) {
        hits.push({ marker, start, end, own: name.own });
      }
    }
  }
  const kept = hits.filter((hit) =>
    hits.every((other) => {
      if (other.marker.id === hit.marker.id) return true;
      const covers = other.start <= hit.start && other.end >= hit.end;
      if (!covers) return true;
      const longer = other.end - other.start > hit.end - hit.start;
      if (longer) return false;
      // The same stretch: the account's own name beats a catalog name, and
      // two names of the same standing leave the stretch to neither.
      return hit.own && !other.own;
    }),
  );
  const first = new Map<string, { marker: IndexedMarker; at: number }>();
  for (const hit of kept) {
    const seen = first.get(hit.marker.id);
    if (!seen || hit.start < seen.at) {
      first.set(hit.marker.id, { marker: hit.marker, at: hit.start });
    }
  }
  return [...first.values()]
    .sort((a, b) => a.at - b.at || a.marker.name.localeCompare(b.marker.name))
    .map((entry) => entry.marker);
}

/**
 * The markers the message names, in the order it names them, at most
 * {@link MAX_ASKED_LAB_MARKERS}. Hidden markers are left out.
 */
export function labMarkersNamedIn(
  index: MarkerIndex,
  message: string,
): IndexedMarker[] {
  return markersNamedIn(index, message).slice(0, MAX_ASKED_LAB_MARKERS);
}

/**
 * The block cut to `maxChars` of JSON: markers are dropped from the end and
 * counted in `omitted` (the same count the snapshot's labs block carries);
 * `null` when not even the first one fits.
 */
export function fitLabsAsked(
  block: CoachLabsBlock,
  maxChars: number,
): CoachLabsBlock | null {
  const left = block.omitted ?? 0;
  for (let keep = block.recent.length; keep > 0; keep -= 1) {
    const omitted = left + block.recent.length - keep;
    const cut: CoachLabsBlock = {
      recent: block.recent.slice(0, keep),
      ...(omitted > 0 ? { omitted } : {}),
    };
    if (JSON.stringify(cut).length <= maxChars) return cut;
  }
  return null;
}

/**
 * The markers a question names with their history, shaped like a named
 * `get_labs` read, or `null` when it names none (or the labs module is off).
 * The named markers past the cap are counted in `omitted`.
 * The no-tools Coach path carries it beside the snapshot as `labsAsked`.
 */
export async function readLabsNamedIn(
  userId: string,
  message: string,
  reach: CoachHistoryReach,
  now: Date = new Date(),
): Promise<CoachLabsBlock | null> {
  if (!message.trim()) return null;
  // The labs module is asked once, here, before the marker index: with labs
  // off, a turn reads no index. The block read below trusts this answer.
  if (!(await isModuleEnabled(userId, "labs"))) return null;
  const index = await loadMarkerIndex(prisma, userId);
  const named = markersNamedIn(index, message);
  const markers = named.slice(0, MAX_ASKED_LAB_MARKERS);
  if (markers.length === 0) return null;
  const block = await buildLabsSnapshotBlock(userId, now, reach, {
    biomarkerIds: markers.map((marker) => marker.id),
    labsEnabled: true,
  });
  // A named marker past the cap is counted, so the model can ask for it.
  const omitted = (block?.omitted ?? 0) + named.length - markers.length;
  return block && omitted > 0 ? { ...block, omitted } : block;
}
