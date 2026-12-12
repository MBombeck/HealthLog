"use client";

import { type ReactNode } from "react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { CardHeader, CardTitle } from "@/components/ui/card";

/**
 * v1.4.28 — shared medication-list row header.
 *
 * The generic `<MedicationCard>` and the `<Glp1MedicationCard>` carry
 * the same two-line row shape on the medications list page. Both rows
 * route their title + dose + drug class through this primitive so the
 * surface stays one consistent shape:
 *
 *   Line 1: `{name}` — bold, `text-lg`
 *   Line 2: `{dose}` outline badge (only when non-empty) + `{categoryLabel}`
 *           outline badge, then the optional state badges, side by side —
 *           `[7,5 mg] [Sonstiges] [Automatic]`
 *
 * The trailing `actions` slot carries the overflow kebab on the right of
 * the row. State badges (without-notification, paused-since, inactive)
 * ride on line 2 alongside the class label so a narrow viewport keeps a
 * single inline run.
 *
 * v1.7.2 — when `href` is set the name + dose + category region
 * becomes a Link to the medication detail page (the former chevron
 * target). The kebab in `actions` is a sibling outside the Link so
 * opening the menu never also navigates.
 *
 * The GLP-1 row previously surfaced a `<Syringe>` glyph + middle-dot
 * separator on line 1 and demoted the dose to a muted inline span. This
 * primitive folds it into the canonical two-line shape; the syringe icon
 * and the dot separator are gone from the list row.
 */
export interface MedicationCardHeaderProps {
  name: string;
  dose: string;
  /** Optional second chip (a lab panel or unit). Medication cards leave it out. */
  categoryLabel?: string;
  /**
   * v1.18.6.1 — an inline chip rendered DIRECTLY to the right of the name on
   * line 1 (e.g. the Vorsorge cadence chip "alle 7 Tage"), mirroring how the
   * medication card surfaces its cadence next to the drug name. Kept distinct
   * from `stateBadges` (which follow the category on line 2).
   */
  nameChip?: ReactNode;
  /**
   * v1.18.10 — inline text rendered DIRECTLY beside the category label on
   * line 2 (e.g. the Vorsorge cadence "alle 7 Tage"). Unlike `nameChip`
   * (a chip on the title line) this reads as part of the metric row itself,
   * inheriting the muted line's weight/colour rather than a shaded pill, so
   * the cadence sits next to the metric name without an alarming grey
   * background.
   */
  metricMeta?: ReactNode;
  stateBadges?: ReactNode;
  actions?: ReactNode;
  /**
   * v1.7.2 — when set, the name + dose + category region links to the
   * medication detail page so the card body is tappable/navigable. The
   * `actions` kebab stays a sibling outside the Link.
   */
  href?: string;
  /** Accessible name for the navigating Link region. */
  linkLabel?: string;
}

export function MedicationCardHeader({
  name,
  dose,
  categoryLabel,
  nameChip,
  metricMeta,
  stateBadges,
  actions,
  href,
  linkLabel,
}: MedicationCardHeaderProps) {
  const body = (
    <>
      <CardTitle className="flex flex-wrap items-center gap-x-2 gap-y-1 text-lg">
        <span>{name}</span>
        {nameChip}
      </CardTitle>
      {/* v1.25.13 — the dose reads as a TAG sitting beside the category badge
          (`[7,5 mg] [Sonstiges]`), not as a muted grey line of its own. Both
          are outline badges on the same row directly under the name so a
          blood-pressure drug and a GLP-1 injection surface their strength the
          same way. Rendered only when a non-empty dose string is supplied —
          Vorsorge / lab-list rows pass `dose=""` and get only the category
          badge. The unit is already localised by `formatDose` at the call site
          (the raw `Medication.dose` carries the English unit key). */}
      <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        {dose ? (
          <Badge
            data-slot="medication-card-header-dose"
            variant="outline"
            className="text-xs"
          >
            {dose}
          </Badge>
        ) : null}
        {categoryLabel ? (
          <Badge variant="outline" className="text-xs">
            {categoryLabel}
          </Badge>
        ) : null}
        {/* v1.18.10 — cadence (and any future metric meta) reads as part of
            the metric line itself: same muted weight/colour as the row, no
            shaded pill. */}
        {metricMeta ? (
          <span className="text-muted-foreground text-xs">{metricMeta}</span>
        ) : null}
        {/* State chips share the chip row, so a card with a state is as
            tall as its neighbour in the grid row. They wrap only when the
            row runs out of width. */}
        {stateBadges ? (
          <span
            data-slot="medication-card-header-state-badges"
            className="contents"
          >
            {stateBadges}
          </span>
        ) : null}
      </div>
    </>
  );

  return (
    <CardHeader>
      <div className="flex items-start justify-between gap-2">
        {href ? (
          <Link
            href={href}
            data-slot="medication-card-header-link"
            className="focus-visible:ring-ring -m-1 min-w-0 space-y-1 rounded-md p-1 focus-visible:ring-2 focus-visible:outline-none"
          >
            {/* First, so the stack's gap does not land under the last
                visible line: a linked header is as tall as a plain one. */}
            {linkLabel ? <span className="sr-only">{linkLabel}</span> : null}
            {body}
          </Link>
        ) : (
          <div className="min-w-0 space-y-1">{body}</div>
        )}
        {actions ? (
          <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
        ) : null}
      </div>
    </CardHeader>
  );
}
