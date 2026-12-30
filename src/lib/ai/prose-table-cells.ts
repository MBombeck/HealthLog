/**
 * What surrounds a figure in a pipe table. A cell is no sentence: "5:12"
 * under "Sleep" gets its meaning from the column's heading and the row's
 * first cell, not from the cells beside it.
 */

/** A heading that makes a figure an end of a span: "Sleep | Start | End". */
const SPAN_END_HEADING =
  /^(?:start|end|from|to|until|begin+|ende|von|bis|début|fin|de|à|inicio|desde|hasta|inizio|fine|dalle|alle|início|fim|das|às|początek|koniec|od|do|einde|van|tot|начало|конец|с|до|시작|종료|开始|结束)$/iu;
const SEPARATOR = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** Where each cell of a table line starts and ends, without the outer bars. */
function cellSpans(line: string): Array<{ start: number; end: number }> {
  const bars = [...line.matchAll(/(?<!\\)\|/g)].map((m) => m.index);
  if (line.trimStart().startsWith("|")) bars.shift();
  const from = line.length - line.trimStart().replace(/^\|/, "").length;
  const starts = [from, ...bars.map((bar) => bar + 1)];
  return starts.map((start, i) => ({ start, end: bars[i] ?? line.length }));
}

const cellText = (line: string, column: number) => {
  const span = cellSpans(line)[column];
  return span
    ? line.slice(span.start, span.end).replaceAll("*", "").trim()
    : "";
};

export interface TableCell {
  /** The cell up to the figure behind "row, column", and from behind it on. */
  before: string;
  after: string;
  /** The column's heading and the row's first cell, where a unit may stand. */
  labels: string[];
}

/** The table cell the figure from `start` to `end` is in; null outside one. */
export function tableCellAround(
  text: string,
  start: number,
  end: number,
): TableCell | null {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const newline = text.indexOf("\n", end);
  const line = text.slice(lineStart, newline < 0 ? text.length : newline);
  if (!line.includes("|")) return null;
  const above = text.slice(0, lineStart).split("\n").slice(0, -1);
  while (above.at(-1)?.includes("|") && !SEPARATOR.test(above.at(-1)!)) {
    above.pop();
  }
  const heading = above.at(-2);
  if (!heading?.includes("|") || !SEPARATOR.test(above.at(-1)!)) return null;

  const at = start - lineStart;
  const column = cellSpans(line).findIndex((c) => at >= c.start && at < c.end);
  const cell = cellSpans(line)[column];
  if (!cell) return null;
  const name = cellText(heading, column);
  const row = column > 0 ? cellText(line, 0) : "";
  const named = row && !SPAN_END_HEADING.test(name) ? `${row}, ` : "";
  return {
    labels: [name, row],
    before: `${named}${name} ${line.slice(cell.start, at).trimStart()}`,
    after: line.slice(end - lineStart, cell.end),
  };
}
