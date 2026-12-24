/**
 * The line structure of Coach prose, free of React: paragraphs, `- ` lists
 * and bounded pipe tables. `prose-blocks.tsx` renders it, `spokenProse` reads
 * it aloud, so both see the same table.
 */
import { stripChartTokens } from "@/lib/insights/chart-tokens";

/**
 * Split a trusted-as-text string into real paragraphs on blank lines.
 * Whitespace-only fragments are dropped. Exported for the streaming
 * paragraph-aware renderer + unit tests.
 */
export function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * `**bold**` span matcher. The ONLY inline emphasis the formatting contract
 * allows the models; anything else (headings, underscores, backticks) stays
 * literal text. No `*` or `\n` inside the span, so an unclosed `**` or a
 * stray asterisk falls through verbatim — fail-closed, never swallowed.
 */
export const BOLD_SPAN_RE = /\*\*([^*\n]+)\*\*/g;

/** `- ` / `– ` / `• ` list-item marker (leading whitespace tolerated). */
export const BULLET_LINE_RE = /^\s*[-–•]\s+/;

type TableAlignment = "left" | "center" | "right";
export type ProseTable = {
  header: string[];
  alignments: TableAlignment[];
  rows: string[][];
};
const MAX_TABLE_COLUMNS = 20;
const MAX_TABLE_ROWS = 100;
// Count the header as well as data cells.
const MAX_TABLE_CELLS = 1000;

// Split only on unescaped pipes, preserving escaped pipes inside a cell.
function tableCells(line: string): string[] | null {
  if (!line.includes("|")) return null;
  const cells: string[] = [];
  let cell = "";
  let delimiters = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\" && line[i + 1] === "|") {
      cell += "|";
      i++;
    } else if (line[i] === "\\" && line[i + 1] === "\\") {
      cell += "\\";
      i++;
    } else if (line[i] === "|") {
      cells.push(cell.trim());
      // Allow one extra empty cell for a leading pipe, but stop before a
      // wide line can allocate an unbounded array of cells.
      if (cells.length > MAX_TABLE_COLUMNS + 1) return null;
      cell = "";
      delimiters++;
    } else {
      cell += line[i];
    }
  }
  if (!delimiters) return null;
  cells.push(cell.trim());
  if (line.trimStart().startsWith("|")) cells.shift();
  if (line.trimEnd().endsWith("|") && cells[cells.length - 1] === "")
    cells.pop();
  return cells.length <= MAX_TABLE_COLUMNS ? cells : null;
}

function tableHeader(
  lines: string[],
  index: number,
): Omit<ProseTable, "rows"> | null {
  const header = tableCells(lines[index] ?? "");
  if (!header || header.length === 0) return null;
  const separator = tableCells(lines[index + 1] ?? "");
  if (
    !separator ||
    header.length !== separator.length ||
    !separator.every((cell) => /^:?-+:?$/.test(cell))
  )
    return null;
  const alignments: TableAlignment[] = separator.map((cell) =>
    cell.startsWith(":") && cell.endsWith(":")
      ? "center"
      : cell.endsWith(":")
        ? "right"
        : "left",
  );
  return { header, alignments };
}

/**
 * Whether a final streaming line is a still-growing table row. Only a line
 * that starts with an explicit `|` is hidden: unprefixed prose after a table
 * (for example "Beta" growing into "Beta | 2", or "After | note") may look
 * like a row fragment once a pipe arrives, but it may also be ordinary text,
 * so it stays visible until the line ends or streaming settles. Completed
 * rows still accept optional outer pipes through `tableCells`.
 */
function isIncompleteTableRow(line: string): boolean {
  return line.trimStart().startsWith("|") && tableCells(line) !== null;
}

/**
 * A row in as many cells as the header has. What a row holds beyond that
 * joins the last cell, so nothing the answer says is dropped.
 */
function fitRow(cells: string[], columns: number): string[] {
  const row = cells.slice(0, columns);
  const rest = cells.slice(columns - 1).filter(Boolean);
  if (cells.length > columns) row[columns - 1] = rest.join(", ");
  while (row.length < columns) row.push("");
  return row;
}

/** Recognize a completed header and separator in a streaming paragraph. */
export function hasTableBlock(text: string): boolean {
  const lines = text.split("\n");
  return lines.some(
    (_, index) =>
      index + 2 < lines.length && tableHeader(lines, index) !== null,
  );
}

export type ProseRun =
  | { kind: "paragraph" | "list"; lines: string[] }
  | { kind: "table"; table: ProseTable };

/**
 * One blank-line-delimited block as its paragraphs, lists and tables. Null
 * when a table exceeds a limit: the whole block then stays text.
 */
export function proseRuns(
  text: string,
  { tables = false, streaming = false } = {},
): ProseRun[] | null {
  const lines = text.split("\n");
  const runs: ProseRun[] = [];
  for (let index = 0; index < lines.length; index++) {
    const header =
      tables && (!streaming || index + 2 < lines.length)
        ? tableHeader(lines, index)
        : null;
    if (header) {
      const table: ProseTable = { ...header, rows: [] };
      index++;
      while (index + 1 < lines.length) {
        const nextIndex = index + 1;
        if (streaming && nextIndex === lines.length - 1) {
          // A trailing line without a newline may still be arriving. Hide it
          // only when it parses as a row fragment of this table; text after
          // the table (and malformed lines) fall through to the paragraph
          // renderer below.
          if (isIncompleteTableRow(lines[nextIndex])) index++;
          break;
        }
        const cells = tableCells(lines[nextIndex]);
        if (!cells) break;
        if (
          table.rows.length >= MAX_TABLE_ROWS ||
          (table.rows.length + 2) * header.header.length > MAX_TABLE_CELLS
        ) {
          return null;
        }
        table.rows.push(fitRow(cells, header.header.length));
        index++;
      }
      runs.push({ kind: "table", table });
      continue;
    }
    const line = lines[index];
    if (streaming && index === lines.length - 1 && line === "") continue;
    const bullets = BULLET_LINE_RE.test(line);
    const kind = bullets ? "list" : "paragraph";
    const last = runs[runs.length - 1];
    if (last && last.kind === kind) last.lines.push(line);
    else runs.push({ kind, lines: [line] });
  }
  return runs;
}

/** A sentence end, so the voice pauses before the next row. */
const SENTENCE_END = /[.!?…。！？]$/u;

/** A table as sentences: every value of a row behind the name of its column. */
function spokenTable({ header, rows }: ProseTable): string {
  const spoken = rows.map((row) =>
    row
      .map((cell, i) => (cell && header[i] ? `${header[i]}: ${cell}` : cell))
      .filter(Boolean)
      .join(", "),
  );
  return (spoken.length > 0 ? spoken : [header.filter(Boolean).join(", ")])
    .filter(Boolean)
    .map((line) => (SENTENCE_END.test(line) ? line : `${line}.`))
    .join("\n");
}

/** A Coach answer as it is read aloud: no tokens, no `**`, no table bars. */
export function spokenProse(text: string): string {
  return splitParagraphs(stripChartTokens(text))
    .map(
      (block) =>
        proseRuns(block, { tables: true })
          ?.map((run) =>
            run.kind === "table"
              ? spokenTable(run.table)
              : run.lines.join("\n"),
          )
          .join("\n") ?? block,
    )
    .join("\n\n")
    .replace(BOLD_SPAN_RE, "$1");
}
