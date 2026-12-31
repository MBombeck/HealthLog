import type { ReactNode, Ref } from "react";
import dynamic from "next/dynamic";
import { Info } from "lucide-react";

import { BackLink } from "@/components/ui/back-link";
import { cn } from "@/lib/utils";

/**
 * The (i) loads with the first page that has one: most headers carry none,
 * and the popover would otherwise ride along in every page's first load.
 * Until it arrives, the same glyph holds its place, so the title does not
 * move when it does.
 */
const InfoPopover = dynamic(
  () => import("@/components/ui/info-popover").then((m) => m.InfoPopover),
  {
    loading: () => (
      <span
        aria-hidden="true"
        data-slot="hint"
        data-hint="page-header-info"
        className="text-muted-foreground -mx-2 -my-3 inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center"
      >
        <Info className="h-3.5 w-3.5" />
      </span>
    ),
  },
);
/**
 * The one canonical page header. Every module surface renders its title
 * through this so the header vocabulary reads identically app-wide: the H1
 * is always `text-2xl font-bold tracking-tight` and no icon sits beside it.
 * An optional back-link rides above the title, and an `actions` slot holds
 * the page's primary buttons to the right of the title block.
 *
 * There is no subtitle. About eighty pages carried a sentence under the
 * title, and almost every one said the title again in sentence form ("Your
 * medications, their schedules and every dose"). What a page has to explain
 * and the surface works without goes behind `info`, the (i) beside the
 * title; what it must say (safety, consent) belongs to the card it concerns,
 * not to the page head.
 *
 * `meta` is the one meta line of a detail page (pattern B): a fact of the
 * record such as a dose or a shared link's label, never copy that describes
 * the page. `page-header-no-subtitle.test.ts` refuses a translated string in
 * it.
 *
 * `headingAs="div"` renders the title as `role="heading" aria-level={1}`
 * instead of an `<h1>`. The Settings and Admin shells paint their heading
 * twice — once above the mobile section strip, once inside the desktop grid
 * row — and only one of the two may be a real `<h1>`. Without this the two
 * shells hand-rolled the whole block to get the second copy, which is how
 * they drifted apart from every module page in the first place.
 *
 * `focusable` makes the H1 a programmatic focus target (`tabIndex={-1}`
 * with a visible ring) and `headingRef` hands the caller the element: a
 * sub-page or a result screen moves focus to its title after a client
 * navigation. `titleAccessory` sits beside the H1 and
 * wraps with it (a nudge glyph, a badge) without becoming part of the
 * heading's accessible name. Both exist so the insights sub-page shell and
 * the check-in screens stop hand-rolling their own heading.
 */
/**
 * A title is never hyphenated: "Medika-mente" beside three buttons read as
 * two words. It wraps between words, and on a phone the actions move under it
 * when they do not fit beside its longest word. `wrap-break-word` is the
 * floor for a word wider than the whole column.
 */
const HEADING_CLASS =
  "min-w-0 text-2xl font-bold tracking-tight wrap-break-word";

/**
 * The (i) follows the last word of the title and never starts a line of its
 * own. The heading runs inline and keeps the glyph's room (8 px gap + 28 px
 * glyph) as padding behind its last word; the glyph is pulled back into that
 * room, so it asks for no width and cannot wrap away from the word.
 */
const INFO_ROOM_CLASS = "pe-9";

export function PageHeader({
  title,
  titleId,
  info,
  infoSlots,
  meta,
  headingAs = "h1",
  backLink,
  topSlot,
  actions,
  headingRef,
  focusable = false,
  titleAccessory,
  className,
}: {
  title: ReactNode;
  titleId?: string;
  /** The (i) beside the title: what the page is, for those who ask. */
  info?: ReactNode;
  /** Names the (i) and its body for a test that looks for one page's hint. */
  infoSlots?: { trigger: string; body?: string };
  /** One meta line of record data under the title (pattern B only). */
  meta?: ReactNode;
  headingAs?: "h1" | "div";
  backLink?: { href: string; label: string; dataSlot?: string };
  /** Optional block above the title (e.g. a hub back-link the shell owns). */
  topSlot?: ReactNode;
  actions?: ReactNode;
  /** The H1 element, for a caller that moves focus to it. */
  headingRef?: Ref<HTMLHeadingElement>;
  /** Makes the H1 a programmatic focus target with a visible ring. */
  focusable?: boolean;
  /** Beside the H1, outside its accessible name (a nudge glyph, a badge). */
  titleAccessory?: ReactNode;
  className?: string;
}) {
  const hasAccessory = Boolean(info || titleAccessory);
  const headingClass = cn(
    HEADING_CLASS,
    hasAccessory && "inline",
    info && INFO_ROOM_CLASS,
  );
  const heading =
    headingAs === "div" ? (
      <div id={titleId} role="heading" aria-level={1} className={headingClass}>
        {title}
      </div>
    ) : (
      <h1
        ref={headingRef}
        id={titleId}
        tabIndex={focusable ? -1 : undefined}
        className={cn(
          headingClass,
          focusable &&
            "focus-visible:ring-ring/50 rounded-sm focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none",
        )}
      >
        {title}
      </h1>
    );
  const titleBlock = hasAccessory ? (
    // The title's own font size, so `align-middle` centres on its letters.
    <div
      className="min-w-0 text-2xl wrap-break-word"
      data-slot="page-header-title"
    >
      {heading}
      {info ? (
        <span className="-ms-7 inline-flex align-middle">
          <InfoPopover
            content={info}
            align="start"
            triggerDataSlot={infoSlots?.trigger ?? "page-header-info"}
            bodyDataSlot={infoSlots?.body}
          />
        </span>
      ) : null}
      {titleAccessory ? (
        <span className="ms-2 inline-flex align-middle">{titleAccessory}</span>
      ) : null}
    </div>
  ) : (
    heading
  );

  // One rule for a header with any number of controls. On a phone the row
  // wraps: the title asks for its longest word, so actions that fit beside it
  // stay there, and the rest move under it as one group. The meta line takes
  // its own full row. From `sm` up it is a grid, and the actions span both
  // rows, so the meta line sits beside them.
  return (
    <div className={cn("space-y-1.5", className)}>
      {backLink ? <BackLink {...backLink} /> : null}
      {topSlot}
      <div
        data-slot="page-header-row"
        // One action's height (`min-h-11`) at the least, with or without
        // actions: a page's content then starts the same distance below its
        // title whether the header carries a 44 px button, a 36 px one or
        // none. Check-ups' four views each bring their own header, and the
        // view switch moved by up to 12 px from one view to the next.
        className={cn(
          "flex min-h-11 flex-wrap items-start gap-x-3 gap-y-1.5 sm:grid",
          actions ? "sm:grid-cols-[minmax(0,1fr)_auto]" : "sm:grid-cols-1",
        )}
      >
        <div className="w-min min-w-0 grow sm:w-auto">{titleBlock}</div>
        {actions ? (
          <div
            className={cn(
              "flex shrink-0 items-center gap-2 max-sm:max-w-full max-sm:flex-wrap sm:col-start-2 sm:row-start-1",
              meta && "sm:row-span-2",
            )}
          >
            {actions}
          </div>
        ) : null}
        {meta ? (
          <p
            data-slot="page-header-meta"
            className="text-muted-foreground truncate text-sm max-sm:basis-full"
          >
            {meta}
          </p>
        ) : null}
      </div>
    </div>
  );
}
