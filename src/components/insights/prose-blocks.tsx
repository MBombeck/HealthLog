"use client";

import { Fragment, type ReactNode } from "react";

import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";
import { stripChartTokens } from "@/lib/insights/chart-tokens";
import { learnUrl } from "@/lib/learn-links";
import { InlineLearnLink } from "@/components/ui/learn-more-link";

/**
 * v1.22 — shared paragraph renderer for every trusted-as-text AI
 * narrative surface (the Coach, the daily briefing, the per-metric /
 * score insight cards, the period narrative).
 *
 * The AI surfaces render their prose as plain React text children — there
 * is NO markdown library and NO `dangerouslySetInnerHTML` anywhere in the
 * tree (the project's XSS posture). Before this helper, three ad-hoc
 * approaches were in the tree (a single `<p>`, a `whitespace-pre-line`
 * `<p>`, and the Coach's word-span renderer), so a model that emitted real
 * paragraph breaks read as one run-on block.
 *
 * `ProseBlocks` settles that into ONE pure, XSS-safe splitter:
 *   - split a TRUSTED plain string on blank lines into real `<p>` blocks;
 *   - a single `\n` inside a paragraph becomes a `<br/>`;
 *   - recognised `/learn/<slug>` references (catalog-whitelisted, already
 *     post-filtered server-side) render as a real, safe `<a>` via
 *     `InlineLearnLink` — a closed-set linkifier, never model HTML.
 *
 * Everything is `String.prototype.split` + React children — no markdown
 * dependency, no injected markup. The one parser reads a bounded pipe table
 * for the Coach (`tables`), and its cells are React text like the rest. The
 * chart-token strip (`stripChartTokens`) runs PER LINE (not on the whole string): it
 * normalises intra-line whitespace, so running it on the full text would
 * collapse the `\n\n` paragraph breaks before they can be split on. Splitting
 * paragraphs first, then stripping each line, keeps the structure intact
 * while still ensuring a stray `metric:<TYPE>` token never surfaces.
 */

/** Default paragraph styling shared by every prose surface + the Coach
 *  streaming tail, so the streamed and settled renders line up exactly. */
export const PROSE_PARAGRAPH_CLASS =
  // Keep consecutive narrative blocks visually connected. The previous
  // 12px paragraph step made short assessments look like separate cards on
  // mobile, especially directly below a status pill or tile heading.
  "leading-relaxed break-words [&:not(:first-child)]:mt-2";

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
 * Catalog-whitelisted `/learn/<slug>` matcher. Mirrors the post-filter's
 * grammar (`learn-link-guard.ts`): the host is optional (relative or the
 * absolute `healthlog.dev/learn/<slug>` form), the slug is the lower-case
 * hyphenated path segment after `/learn/`. The capture is validated against
 * the published catalog (`learnUrl`) before an anchor renders — an unknown
 * slug stays plain text, so a drifted post-filter can never produce a
 * clickable invented link.
 */
const LEARN_URL_RE =
  /(?:https?:\/\/)?(?:[a-z0-9.-]*healthlog\.dev)?\/learn\/[a-z0-9-]+\/?/gi;

/**
 * Turn a trusted single line of text into React children, rendering any
 * catalog-known `/learn/<slug>` reference as a safe `InlineLearnLink` and
 * leaving everything else as plain text nodes. An unknown slug (which the
 * server post-filter should already have stripped) falls through as plain
 * text — fail-closed, never a fabricated anchor.
 */
function linkifyLearnLinks(line: string): ReactNode {
  if (!line.includes("/learn/")) return line;

  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  // `matchAll` over a global regex gives each match with its index so we
  // slice the surrounding text verbatim — no mutation of the source.
  for (const match of line.matchAll(LEARN_URL_RE)) {
    const matched = match[0];
    const start = match.index ?? 0;
    // The slug is the path segment after `/learn/`, minus a trailing slash.
    const slug = matched
      .slice(matched.indexOf("/learn/") + "/learn/".length)
      .replace(/\/$/, "")
      .toLowerCase();
    if (learnUrl(slug) == null) continue; // unknown slug → leave as plain text

    if (start > lastIndex) nodes.push(line.slice(lastIndex, start));
    nodes.push(
      <InlineLearnLink key={`learn-${key++}`} slug={slug}>
        {matched}
      </InlineLearnLink>,
    );
    lastIndex = start + matched.length;
  }
  if (nodes.length === 0) return line;
  if (lastIndex < line.length) nodes.push(line.slice(lastIndex));
  return <>{nodes}</>;
}

/**
 * `**bold**` span matcher. The ONLY inline emphasis the formatting contract
 * allows the models; anything else (headings, underscores, backticks) stays
 * literal text. No `*` or `\n` inside the span, so an unclosed `**` or a
 * stray asterisk falls through verbatim — fail-closed, never swallowed.
 */
const BOLD_SPAN_RE = /\*\*([^*\n]+)\*\*/g;

/**
 * Render one line's inline content: closed-set `**bold**` spans become
 * `<strong>`, and each plain/bold fragment runs through the catalog-
 * whitelisted Learn linkifier. Pure `matchAll` + slicing over the trusted
 * string — no parser, no markup passthrough.
 */
function renderInline(line: string, linkify: boolean): ReactNode {
  const linkified = (s: string) => (linkify ? linkifyLearnLinks(s) : s);
  if (!line.includes("**")) return linkified(line);

  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  for (const match of line.matchAll(BOLD_SPAN_RE)) {
    const start = match.index ?? 0;
    if (start > lastIndex)
      nodes.push(
        <Fragment key={`t-${key++}`}>
          {linkified(line.slice(lastIndex, start))}
        </Fragment>,
      );
    nodes.push(<strong key={`b-${key++}`}>{linkified(match[1])}</strong>);
    lastIndex = start + match[0].length;
  }
  if (nodes.length === 0) return linkified(line);
  if (lastIndex < line.length)
    nodes.push(
      <Fragment key={`t-${key++}`}>
        {linkified(line.slice(lastIndex))}
      </Fragment>,
    );
  return <>{nodes}</>;
}

/**
 * Render one paragraph's inner text: each single `\n` becomes a `<br/>`, each
 * line is (optionally) chart-token-stripped, then run through the closed-set
 * inline renderer (`**bold**` + the catalog-whitelisted Learn linkifier).
 * Stripping per LINE preserves the `\n` breaks that a whole-string strip
 * would collapse. Exported so the Coach streaming renderer can settle
 * completed paragraphs with the same markup the non-streaming path produces.
 */
export function ParagraphText({
  text,
  strip = false,
  linkify = true,
}: {
  text: string;
  strip?: boolean;
  linkify?: boolean;
}) {
  const lines = text.split("\n");
  return (
    <>
      {lines.map((line, i) => {
        const cleaned = strip ? stripChartTokens(line) : line;
        return (
          <Fragment key={i}>
            {i > 0 && <br />}
            {renderInline(cleaned, linkify)}
          </Fragment>
        );
      })}
    </>
  );
}

/** `- ` / `– ` / `• ` list-item marker (leading whitespace tolerated). */
const BULLET_LINE_RE = /^\s*[-–•]\s+/;

type TableAlignment = "left" | "center" | "right";
type ProseTable = {
  header: string[];
  alignments: TableAlignment[];
  rows: string[][];
};
const MAX_TABLE_COLUMNS = 20;
const MAX_TABLE_ROWS = 100;
// Count the header as well as data cells.
const MAX_TABLE_CELLS = 1000;
const TABLE_ALIGNMENT_CLASSES: Record<TableAlignment, string> = {
  left: "text-left",
  center: "text-center",
  // A number stays on one line with its unit; the table scrolls instead.
  right: "text-right whitespace-nowrap tabular-nums",
};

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
    !separator.every((cell) => /^:?-{3,}:?$/.test(cell))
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
function isIncompleteTableRow(line: string, columns: number): boolean {
  if (!line.trimStart().startsWith("|")) return false;
  const cells = tableCells(line);
  return cells !== null && cells.length <= columns;
}

/** Recognize a completed header and separator in a streaming paragraph. */
export function hasTableBlock(text: string): boolean {
  const lines = text.split("\n");
  return lines.some(
    (_, index) =>
      index + 2 < lines.length && tableHeader(lines, index) !== null,
  );
}

/** A Markdown table, in the anatomy of the Coach's own result table. */
function ProseTableView({
  table,
  className,
  strip,
  linkify,
}: {
  table: ProseTable;
  className: string;
  strip: boolean;
  linkify: boolean;
}) {
  const { t } = useTranslations();
  return (
    <div
      role="region"
      aria-label={t("coach.result.viewTable")}
      tabIndex={0}
      className={cn(
        className,
        "focus-visible:ring-input-focus relative overflow-x-auto rounded-md outline-none focus-visible:ring-2",
      )}
    >
      <table className="w-full text-sm">
        <thead data-slot="table-header" className="[&_tr]:border-b">
          <tr data-slot="table-row" className="border-b hover:bg-transparent">
            {table.header.map((cell, j) => (
              <th
                key={j}
                data-slot="table-head"
                scope="col"
                className={cn(
                  "text-foreground h-9 px-3 align-middle font-medium break-words whitespace-normal",
                  TABLE_ALIGNMENT_CLASSES[table.alignments[j]],
                )}
              >
                <ParagraphText text={cell} strip={strip} linkify={linkify} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody data-slot="table-body" className="[&_tr:last-child]:border-0">
          {table.rows.map((row, j) => (
            <tr
              key={j}
              data-slot="table-row"
              className="hover:bg-muted/50 border-b transition-colors"
            >
              {row.map((cell, k) => (
                <td
                  key={k}
                  data-slot="table-cell"
                  className={cn(
                    "px-3 py-1.5 align-middle break-words whitespace-normal",
                    TABLE_ALIGNMENT_CLASSES[table.alignments[k]],
                  )}
                >
                  <ParagraphText text={cell} strip={strip} linkify={linkify} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Render ONE blank-line-delimited block: consecutive `- ` lines group into a
 * real `<ul>` (marker stripped, one `<li>` per line), the remaining line runs
 * render as `<p>` with `<br/>` joins — so a model reply that enumerates
 * ("- option one\n- option two") reads as a list instead of dash-prefixed
 * text lines. Same pure line-splitting as everything else here: no parser,
 * no markup passthrough. Exported for the Coach streaming renderer.
 */
export function ProseBlock({
  text,
  strip = false,
  linkify = true,
  paragraphClassName,
  tables = false,
  streaming = false,
}: {
  text: string;
  strip?: boolean;
  linkify?: boolean;
  paragraphClassName?: string;
  tables?: boolean;
  streaming?: boolean;
}) {
  const blockClass = cn(paragraphClassName ?? PROSE_PARAGRAPH_CLASS);
  const lines = text.split("\n");
  const runs: Array<
    | { kind: "paragraph" | "list"; lines: string[] }
    | { kind: "table"; table: ProseTable }
  > = [];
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
          if (isIncompleteTableRow(lines[nextIndex], header.header.length))
            index++;
          break;
        }
        const cells = tableCells(lines[nextIndex]);
        if (!cells || cells.length > header.header.length) break;
        if (
          table.rows.length >= MAX_TABLE_ROWS ||
          (table.rows.length + 2) * header.header.length > MAX_TABLE_CELLS
        ) {
          // Keep the entire block visible when its table exceeds a limit.
          return (
            <p className={blockClass}>
              <ParagraphText text={text} strip={strip} linkify={linkify} />
            </p>
          );
        }
        while (cells.length < header.header.length) cells.push("");
        table.rows.push(cells);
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
  return (
    <>
      {runs.map((run, i) =>
        run.kind === "table" ? (
          <ProseTableView
            key={i}
            table={run.table}
            className={blockClass}
            strip={strip}
            linkify={linkify}
          />
        ) : run.kind === "list" ? (
          <ul key={i} className={cn(blockClass, "list-disc space-y-1 pl-5")}>
            {run.lines.map((line, j) => (
              <li key={j}>
                <ParagraphText
                  text={line.replace(BULLET_LINE_RE, "")}
                  strip={strip}
                  linkify={linkify}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p key={i} className={blockClass}>
            <ParagraphText
              text={run.lines.join("\n")}
              strip={strip}
              linkify={linkify}
            />
          </p>
        ),
      )}
    </>
  );
}

export interface ProseBlocksProps {
  /** Trusted-as-text prose (model output already verified server-side). */
  text: string;
  /**
   * Strip stray `metric:<TYPE>` chart tokens first (defence-in-depth).
   * Defaults true for AI prose; pass false for already-cleaned input or
   * for plain user text where a literal `metric:` substring is meaningful.
   */
  strip?: boolean;
  /** Linkify catalog-known `/learn/<slug>` references. Default true. */
  linkify?: boolean;
  /** Per-paragraph class override (defaults to `PROSE_PARAGRAPH_CLASS`). */
  paragraphClassName?: string;
  /** Enable simple Markdown tables for Coach answers. */
  tables?: boolean;
}

export function ProseBlocks({
  text,
  strip = true,
  linkify = true,
  paragraphClassName,
  tables = false,
}: ProseBlocksProps) {
  // Split on blank lines FIRST (raw text), then strip per line inside
  // `ParagraphText` — a whole-string strip would collapse the breaks.
  // Drop a paragraph that is empty once its tokens are stripped (a rare
  // token-only line), so no hollow `<p>` renders.
  const paras = splitParagraphs(text).filter(
    (p) => !strip || stripChartTokens(p).length > 0,
  );
  return (
    <>
      {paras.map((p, i) => (
        <ProseBlock
          key={i}
          text={p}
          strip={strip}
          linkify={linkify}
          paragraphClassName={paragraphClassName}
          tables={tables}
        />
      ))}
    </>
  );
}
