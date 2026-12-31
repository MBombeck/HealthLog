"use client";

import { useState } from "react";

import { useFormatters, useTranslations } from "@/lib/i18n/context";
import {
  PatternDismissButton,
  PatternDismissedNotice,
  usePatternDismissalOverrides,
} from "@/components/insights/pattern-dismiss-action";
import type { DiscoveredCorrelation } from "@/lib/queries/use-correlation-discovery";

/** How many relations a card lists before "View all" takes over. */
export const RELATIONS_ON_A_CARD = 3;

/** Below this the rounded figure reads as zero, which no q-value is. */
const SMALLEST_Q = 0.001;

/**
 * Discovered relations between two of the person's values, from the
 * all-pairs scan behind `/api/insights/correlations`. Only pairs that survive
 * its false-discovery correction arrive here; nothing is computed or filtered
 * by strength on this side, and every sentence is the server's own finding,
 * so a relation reads the same wherever it stands.
 *
 * A header-less list for the surface that owns the read: the mood page's
 * "What stands out" and the metric pages' `<MetricRelationsCard>` show the
 * strongest three and say how many days each rests on; `/insights/relations`
 * holds them all, with the method and the figures behind each. The caution
 * stands once, under the list.
 */
export function DiscoveredRelations({
  pairs,
  statistics = false,
  limit,
}: {
  pairs: DiscoveredCorrelation[];
  /** The figures behind each pair, for the page that lists them all. */
  statistics?: boolean;
  /** At most this many, the strongest first. */
  limit?: number;
}) {
  const { t } = useTranslations();
  const nf = useFormatters();
  const dismissal = usePatternDismissalOverrides();
  // Decided on here: such a pair keeps its place, so its notice (and the
  // focus on it) stays where the button was.
  const [decided, setDecided] = useState<ReadonlySet<string>>(new Set());

  if (pairs.length === 0) return null;

  const decide = (patternId: string, dismissed: boolean) => {
    setDecided((ids) => new Set(ids).add(patternId));
    dismissal.setDismissed(patternId, dismissed);
  };
  // A pair dismissed on an earlier visit gives its place on a card to the
  // next one; the page that lists them all still offers to show it again.
  const open = pairs.filter(
    (pair) =>
      !pair.dismissed ||
      (pair.patternId !== undefined && decided.has(pair.patternId)),
  );
  const shown =
    limit === undefined
      ? pairs
      : (open.length > 0 ? open : pairs).slice(0, limit);

  return (
    <div data-slot="discovered-relations" className="space-y-2">
      <ul className="divide-border divide-y">
        {shown.map((pair) => {
          const patternId = pair.patternId;
          const key = `${pair.behaviour}->${pair.outcome}`;
          if (
            patternId &&
            dismissal.isDismissed(patternId, pair.dismissed === true)
          ) {
            return (
              <li key={key} className="py-2">
                <PatternDismissedNotice
                  compact
                  patternId={patternId}
                  finding={pair.finding}
                  takesFocus={dismissal.lastDecided === patternId}
                  onRestored={() => decide(patternId, false)}
                  onSettled={() => dismissal.clearDismissed(patternId, false)}
                />
              </li>
            );
          }
          return (
            <li
              key={key}
              className="flex flex-col gap-1 py-2 text-sm"
              data-slot="discovered-pair"
            >
              <span className="text-foreground">{pair.finding}</span>
              <span className="text-muted-foreground text-xs">
                {statistics
                  ? t("insights.mood.discovery.stat", {
                      n: pair.n,
                      r: nf.number(pair.r, 2),
                      q:
                        pair.qValue < SMALLEST_Q
                          ? `q < ${nf.number(SMALLEST_Q, 3)}`
                          : `q = ${nf.number(pair.qValue, 3)}`,
                    })
                  : t("insights.mood.dimensions.window", { days: pair.n })}
              </span>
              {patternId ? (
                <PatternDismissButton
                  patternId={patternId}
                  finding={pair.finding}
                  takesFocus={dismissal.lastDecided === patternId}
                  onDismissed={() => decide(patternId, true)}
                  onSettled={() => dismissal.clearDismissed(patternId, true)}
                  className="self-start"
                />
              ) : null}
            </li>
          );
        })}
      </ul>
      <p
        data-slot="relations-caution"
        className="text-muted-foreground text-xs"
      >
        {t("insights.correlation.caution")}
      </p>
    </div>
  );
}
