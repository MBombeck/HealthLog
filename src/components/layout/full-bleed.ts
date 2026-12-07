import { pageHref } from "@/lib/links/pages";

/**
 * Whether the shell renders a page edge to edge.
 *
 * The Coach page is the one full-bleed route: its conversations panel sits
 * flush against the right edge of the viewport and the page owns every
 * scroll area inside it. The shell then drops its centred container and
 * padding, and `<main>` drops its reserved scrollbar gutter, which would
 * otherwise paint a dead strip to the right of the panel on
 * classic-scrollbar platforms.
 *
 * Exactly `/coach`: its sub-pages (plans, conversations) are ordinary pages
 * in the padded frame. A refusal on `/coach` (outside a shared record, or
 * the module switched off) renders a card, so it keeps the padded frame too.
 */
const FULL_BLEED_PATH = "/coach";

export function isFullBleedPage(args: {
  pathname: string;
  outsideSharedRecord: boolean;
  moduleOff: boolean;
}): boolean {
  return (
    args.pathname === FULL_BLEED_PATH &&
    !args.outsideSharedRecord &&
    !args.moduleOff
  );
}

/**
 * The page frame's width. Every page keeps the standard frame
 * (`max-w-screen-xl`) except the timeline, whose chart reads better the more
 * of the window it gets: from a 1600 px viewport its frame grows with the
 * window up to the wide cap in `MAIN_CONTENT_WRAPPER_CLASS`. The header sits
 * in the same frame, so it stays aligned with the chart. Exactly
 * `/timeline`, and only this list: a wider page is a decision, not a default.
 */
export type PageWidth = "standard" | "wide";

const WIDE_PATHS: ReadonlySet<string> = new Set([pageHref("timeline")]);

export function pageWidth(pathname: string): PageWidth {
  return WIDE_PATHS.has(pathname) ? "wide" : "standard";
}
