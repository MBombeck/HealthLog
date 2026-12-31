/**
 * The one cutter for the machine blocks a Coach reply may carry:
 *
 *   ---NAME---
 *   key: value
 *   ---END---
 *
 * Every parser (evidence, cadence, reminder, action, follow-ups,
 * clarification) gets its body from `cutCoachBlock`, so they share one answer
 * to where a block starts and ends and what stays prose. The text on both
 * sides of a block is kept: a model that writes a card block after the
 * evidence block, as the prompt asks, keeps the card.
 */

import { withoutMark } from "./emergency-number";

/** Every block a reply may carry. A new block is added here first. */
export const COACH_BLOCK_NAMES = [
  "KEYVALUES",
  "SUGGEST-REMINDER",
  "REMEMBER",
  "SUGGEST-ACTION",
  "FOLLOWUPS",
  "CLARIFY",
] as const;
export type CoachBlockName = (typeof COACH_BLOCK_NAMES)[number];

export const COACH_BLOCK_END = "---END---";

export const coachBlockMarker = (name: CoachBlockName): string =>
  `---${name}---`;
const MARKERS = [...COACH_BLOCK_NAMES.map(coachBlockMarker), COACH_BLOCK_END];

export interface CoachBlockCut {
  /**
   * The reply without any block of this name, the pieces around them joined
   * by a blank line. The same string when there was nothing to cut.
   */
  prose: string;
  /** The first block's body, at most `cap` characters; null without a block. */
  body: string | null;
  /** False when that block had no `---END---` of its own. */
  closed: boolean;
  /** True when the body was longer than `cap`. */
  truncated: boolean;
}

/**
 * A reply cut off inside a marker ("…worth a look.\n---SUGGEST-ACTIO") ends in
 * a fragment no parser recognises. Drop it. A bare `---` is a separator the
 * model may have meant and stays.
 */
function dropPartialMarker(text: string): string {
  const at = text.lastIndexOf("---");
  if (at === -1) return text;
  const tail = text.slice(at).trimEnd();
  return tail.length > 3 && MARKERS.some((marker) => marker.startsWith(tail))
    ? text.slice(0, at).trimEnd()
    : text;
}

/** The prose around what was cut, a blank line between the pieces. */
const joinPieces = (pieces: string[]): string =>
  pieces
    .map((piece) => piece.trim())
    .filter((piece) => piece.length > 0)
    .join("\n\n");

/**
 * Where the body that starts `text` ends: at its `---END---`, or, when the
 * model forgot it, at the next other block's marker, so an unclosed block
 * never swallows the one behind it. Neither: the rest is the body.
 */
function bodyEnd(
  text: string,
  name: CoachBlockName,
): { at: number; resume: number; closed: boolean } {
  let at = text.length;
  for (const other of COACH_BLOCK_NAMES) {
    if (other === name) continue;
    const next = text.indexOf(coachBlockMarker(other));
    if (next !== -1 && next < at) at = next;
  }
  const end = text.indexOf(COACH_BLOCK_END);
  return end !== -1 && end < at
    ? { at: end, resume: end + COACH_BLOCK_END.length, closed: true }
    : { at, resume: at, closed: false };
}

/** Cut every block named `name` out of `raw` and return the first one's body. */
export function cutCoachBlock(
  raw: string,
  name: CoachBlockName,
  cap = Infinity,
): CoachBlockCut {
  const open = coachBlockMarker(name);
  let rest = dropPartialMarker(raw);
  if (!rest.includes(open)) {
    return { prose: rest, body: null, closed: false, truncated: false };
  }
  const pieces: string[] = [];
  let first: { body: string; closed: boolean } | null = null;
  for (let at = rest.indexOf(open); at !== -1; at = rest.indexOf(open)) {
    pieces.push(rest.slice(0, at));
    const afterOpen = rest.slice(at + open.length);
    const end = bodyEnd(afterOpen, name);
    first ??= { body: afterOpen.slice(0, end.at), closed: end.closed };
    rest = afterOpen.slice(end.resume);
  }
  pieces.push(rest);
  const body = first?.body ?? "";
  return {
    prose: joinPieces(pieces),
    body: withoutMark(body.slice(0, cap)),
    closed: first?.closed ?? false,
    truncated: body.length > cap,
  };
}

/**
 * Every known block and any end marker left without its block, taken out.
 * For text whose blocks have been read, and for readers that only want prose.
 */
export function stripCoachBlocks(raw: string): string {
  let prose = raw;
  for (const name of COACH_BLOCK_NAMES)
    prose = cutCoachBlock(prose, name).prose;
  return joinPieces(prose.split(COACH_BLOCK_END));
}

/** Pull one `key: value` line out of a block body (first match wins). */
export function blockField(body: string, key: string): string | null {
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    const colon = line.indexOf(":");
    if (colon < 1) continue;
    if (line.slice(0, colon).trim().toLowerCase() !== key) continue;
    const value = line
      .slice(colon + 1)
      .trim()
      // Strip a trailing inline comment + surrounding quotes/backticks.
      .replace(/\s+#.*$/, "")
      .replace(/^["'`]|["'`]$/g, "")
      .trim();
    if (value) return value;
  }
  return null;
}
