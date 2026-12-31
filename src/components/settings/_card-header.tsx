"use client";

/**
 * `<SettingsCardHeader>` — v1.4.33 polish primitive.
 *
 * Every Settings card paints the same shape: a primary icon, a title,
 * an optional status surface (badge / pill / inline switch), and an
 * optional short description below the title. Before this primitive
 * the codebase carried five different `flex flex-wrap items-start
 * justify-between` permutations across `account-section.tsx`,
 * `integrations-section.tsx`, `notification-status-card.tsx`,
 * `telegram-card.tsx`, `ntfy-card.tsx`, `web-push-card.tsx`,
 * `api-section.tsx`, and `advanced-section.tsx`. A mechanical drift
 * report listed
 * one card with `mb-4 flex items-center gap-2`, the next with
 * `flex flex-col gap-3 sm:flex-row sm:justify-between`, another with
 * `flex flex-wrap items-start justify-between`, etc.
 *
 * The primitive consolidates the contract:
 *   - Icon left, title right of it (`gap-2` between them).
 *   - Optional status slot lives top-right at every width; a long title
 *     wraps inside its own column beside it. A switch there stands alone:
 *     its state is its own, no "On" / "Off" word beside it.
 *   - Description is muted text, sits below the title row.
 *
 * Call sites can still wire their own action surfaces inside the body
 * of the card — the primitive only owns the *header* slice, not the
 * footer or the form rows.
 */

import * as React from "react";
import dynamic from "next/dynamic";
import type { LucideIcon } from "lucide-react";

import { useSheetCardMode } from "@/components/settings/sheet-surface";
import { cn } from "@/lib/utils";

/**
 * Loaded only by a card that has an `info`: every settings and admin card
 * renders this header, and a static import put the popover runtime on the
 * first load of every page that shows one, (i) or not.
 */
const InfoPopover = dynamic(() =>
  import("@/components/ui/info-popover").then((mod) => mod.InfoPopover),
);

export interface SettingsCardHeaderProps {
  /** Lucide icon component; rendered as `text-muted-foreground h-5 w-5`.
   *  Neutral by design — primary/purple stays reserved for actions and
   *  highlight states, never for section-header iconography. */
  icon: LucideIcon;
  /** Card title — rendered as `<h2 class="text-lg font-semibold">`.
   *  Accepts a node so a card can wrap the title in a link. */
  title: React.ReactNode;
  /** Optional id for the `<h2>` so an outer `aria-labelledby`
   *  attribute on the card itself can reference it. */
  titleId?: string;
  /** Optional inline accessory rendered in the title row, immediately
   *  after the title (e.g. a tag chip + experimental badge). The title
   *  row wraps so the accessories reflow below on a narrow viewport. */
  titleAccessory?: React.ReactNode;
  /** Optional description rendered as muted text below the title row.
   *  Exactly ONE sentence, guideline ≤ 120 characters (design standards
   *  §3). A node is accepted so the sentence can carry an inline link,
   *  not so it can carry a second paragraph — the slot owns no vertical
   *  rhythm, so a stack of `<p>`s collapses into one run and reads
   *  broken. Multi-sentence prose goes in the body as
   *  `<p className="text-sm">` (foreground). */
  description?: React.ReactNode;
  /**
   * Optional explanation behind the (i) beside the title. For a card whose
   * name does not say enough on its own but whose explanation is not a
   * caution either: the sentence stays one tap away instead of standing as a
   * grey line under every visit. A caution (data leaves the server,
   * something is deleted) stays a `description`.
   */
  info?: React.ReactNode;
  /** Optional deep-link anchor: the header carries it as its `id` (with the
   *  shell's `scroll-mt-28`), so `/settings/<section>#<anchor>` lands on this
   *  card. The command palette links every card it lists this way; the
   *  anchors it relies on are pinned in `src/lib/command-palette/
   *  settings-cards.ts`. */
  anchor?: string;
  /** Stable spotlight-tour anchor, rendered as `data-tour-id` on the header. */
  tourId?: string;
  /** Optional right-aligned status surface — typically a badge. */
  status?: React.ReactNode;
  /**
   * The header of a `flush` card whose body is `SettingRows`: one 56 px row
   * with the card's inset, the same height as the rows under it, title and
   * status centred on it. Such a header carries no description.
   */
  rows?: boolean;
  /** Optional extra classes applied to the outer wrapper. */
  className?: string;
}

export function SettingsCardHeader({
  icon: Icon,
  title,
  titleId,
  titleAccessory,
  description,
  info,
  status,
  anchor,
  tourId,
  rows = false,
  className,
}: SettingsCardHeaderProps) {
  // In an integration sheet the sheet's own title names the card it is about;
  // a further card in the same sheet keeps its title as a subheading.
  const sheetMode = useSheetCardMode();
  if (sheetMode === "hide-header") return null;
  if (sheetMode === "subheading") {
    return (
      <h3 id={titleId} className="text-sm font-medium">
        {title}
      </h3>
    );
  }
  return (
    <header
      id={anchor}
      data-tour-id={tourId}
      data-rows={rows ? "" : undefined}
      className={cn(
        rows
          ? "flex min-h-14 items-center gap-2 px-4 py-2 md:px-6"
          : "flex items-start gap-2",
        anchor && "scroll-mt-28",
        className,
      )}
    >
      <Icon
        className={
          rows
            ? "text-muted-foreground h-5 w-5 shrink-0"
            : "text-muted-foreground mt-0.5 h-5 w-5 shrink-0"
        }
        aria-hidden="true"
      />
      {/* Title + description share one column to the RIGHT of the icon, so the
          description left-aligns with the title rather than slipping back under
          the icon gutter. */}
      <div className="min-w-0 flex-1 space-y-1">
        {/* One row, never wrapping (UI standards §11): a long title wraps
            inside its own column, the status stays at the top right beside
            it instead of slipping under the title on a phone. */}
        <div
          className={
            rows
              ? "flex items-center justify-between gap-3"
              : "flex items-start justify-between gap-3"
          }
        >
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <h2
              id={titleId}
              className="min-w-0 text-lg font-semibold break-words hyphens-auto"
            >
              {title}
            </h2>
            {info ? (
              <InfoPopover
                content={info}
                align="start"
                triggerDataSlot="settings-card-info"
              />
            ) : null}
            {titleAccessory}
          </div>
          {status ? (
            <div className="flex shrink-0 items-center gap-2">{status}</div>
          ) : null}
        </div>
        {/* One sentence, one text run. This slot deliberately carries no
            `space-y-*`: the vertical rhythm was the licence call sites used
            to stack explainer paragraphs into a muted `text-xs` slot.
            The `data-slot` is what a browser test targets — asserting the
            sentence's bytes couples the suite to wording, and a text diet
            then breaks specs that were never about the words. */}
        {description ? (
          <div
            data-slot="settings-card-description"
            className="text-muted-foreground text-xs"
          >
            {description}
          </div>
        ) : null}
      </div>
    </header>
  );
}
