import { Flame, RotateCw } from "lucide-react";

import { Progress } from "@/components/ui/progress";
import { useTranslations, useFormatters } from "@/lib/i18n/context";
import { InlineAction } from "@/components/ui/inline-action";

interface MedicationComplianceBarsProps {
  /**
   * The long-window rate through `shownAdherence`: null when the window
   * holds no dose to score, rendered as "no doses yet" and never as a figure.
   */
  rate30: number | null;
  streak: number;
  /**
   * The span of the window in days. The server scales it to the dosing
   * cadence (30 for dense meds, up to 365 for sparse ones), so the label
   * follows the chosen window. Defaults to 30.
   */
  longDays?: number;
  /**
   * Projected supply runway in whole days, set ONLY while it sits below the
   * user's low-stock threshold (the card variants gate it). Non-null renders
   * the muted warning-toned "Vorrat: ≈ N Tage" notice on the meta row, flush
   * right beside the streak flame; null keeps the row free of stock noise.
   */
  lowStockRunwayDays?: number | null;
}

/**
 * The always-mounted `min-h-4` meta row beneath the two bars. It carries the
 * streak flame (left) and, when supply has dropped below the user's runway
 * threshold, the low-stock notice (right, `ml-auto`). Both ride the SAME
 * reserved slot every compliance state already holds, so the low-stock line
 * no longer inserts a flow row above the bars — the two bars stay aligned
 * across a grid row whether or not a card is low on supply. The row stays
 * mounted at `min-h-4` even when empty so a streak / low-stock state arriving
 * or expiring never changes the card height.
 */
function ComplianceMetaRow({
  streak,
  lowStockRunwayDays,
  note,
}: {
  streak: number;
  lowStockRunwayDays: number | null;
  /** A muted line in the streak's place, for a state that has no streak. */
  note?: string;
}) {
  const { t } = useTranslations();
  return (
    <div className="flex min-h-4 items-center gap-4 text-xs">
      {note ? (
        <span className="text-muted-foreground min-w-0 truncate">{note}</span>
      ) : null}
      {streak > 0 && (
        <span className="text-warning flex items-center gap-1 font-medium">
          <Flame className="h-3.5 w-3.5" />
          {streak}{" "}
          {streak === 1
            ? t("medications.dayStreakOne")
            : t("medications.dayStreak")}
        </span>
      )}
      {lowStockRunwayDays != null && (
        <span
          className="text-warning ml-auto font-medium"
          data-slot="medication-card-low-stock"
        >
          {t("medications.cardLowStockRunway", { days: lowStockRunwayDays })}
        </span>
      )}
    </div>
  );
}

/**
 * The compliance bar plus the day-streak flame for the medication cards.
 * Extracted from the generic and GLP-1 cards so the bar is structurally
 * identical rather than hand-synced.
 *
 * One window per card: the long one, scaled to the dosing cadence (30 days
 * for a daily med, up to 365 for a rare injection). The short window used to
 * sit above it with its own label; the two said nearly the same thing twice.
 * What the rate measures is explained once per page, by the `?` beside the
 * page title (`ComplianceInfoTip`), not on every card.
 *
 * v1.15.9 — the per-row dose count (`· 12 / 12`) is gone: the operator wants
 * the percentage only. The auto-miss engine now makes the two windows'
 * percentages genuinely diverge, so the counts no longer earn the row noise.
 * The engine still carries `expected` / `taken` / `missed` on the wire for
 * iOS + the Health Score; the card simply does not render them.
 *
 * The streak flame uses the semantic `text-warning` token (an alias over
 * Dracula orange in dark mode, AA-safe on the light card). The generic card
 * historically drifted onto Tailwind stock `text-orange-400`, and the flame
 * later carried the raw `text-warning` palette token; v1.12.2 routes
 * it through the semantic vocabulary the rest of the status surface uses.
 */
export function MedicationComplianceBars({
  rate30,
  streak,
  longDays = 30,
  lowStockRunwayDays = null,
}: MedicationComplianceBarsProps) {
  const { t } = useTranslations();
  const fmt = useFormatters();

  const longLabel = t("medications.complianceWindow", { days: longDays });

  // v1.12.2 — route the rate through the locale number formatter and round
  // so a non-integer rate (e.g. 33.333) never leaks raw into the caption,
  // matching how every other percentage renders.
  // The percent comes from the locale's own formatter ("100 %" in German,
  // "100%" in English), the same as on the detail page.
  const longRounded = rate30 === null ? null : Math.round(rate30);
  const noDoses = t("medications.complianceNoDoses");
  const longPct =
    longRounded === null ? noDoses : fmt.percent(longRounded / 100);

  // v1.16.6 — the row carries a FIXED geometry: the label line is pinned to
  // one text line (`h-5` + `truncate`) and the bar to `h-2`, so neither a
  // long locale label wrapping nor any status-coloured caption can change
  // its height. Status is colour / text only — never geometry; the bars
  // across a grid row always align.
  return (
    // The rate rides the block as a plain data attribute. The percentage
    // itself is locale-formatted text inside a fixed-height caption, and
    // the bar beside it is a shadcn `Progress` that keeps its value for the
    // indicator transform and never forwards it to the primitive — so the one
    // number this card exists to show has, until now, been readable only by
    // parsing a translated string. The attributes carry the ROUNDED value the
    // caption renders, so a reader and an assertion see the same figure.
    // Presentation is untouched; the loading and error variants below stay
    // free of them, which is what makes their presence mean "loaded".
    <div
      className="space-y-2.5"
      data-slot="medication-card-compliance"
      data-rate-long={longRounded ?? undefined}
    >
      <div className="space-y-1.5">
        <div className="flex h-5 items-center justify-between text-sm">
          <span className="text-muted-foreground min-w-0 truncate">
            {longLabel}
          </span>
          <span
            className={
              longRounded === null
                ? "text-muted-foreground shrink-0"
                : "shrink-0 font-medium"
            }
          >
            {longPct}
          </span>
        </div>
        <Progress value={rate30 ?? 0} className="h-2" aria-label={longLabel} />
      </div>

      {/* Streak flame + low-stock notice — the shared meta row, always
          mounted at `min-h-4` so a streak or low-stock state arriving (or
          expiring) never changes the card height and the action row below
          stays on one baseline across a grid row. The skeleton and error
          fallbacks reserve the same slot through the same component. */}
      <ComplianceMetaRow
        streak={streak}
        lowStockRunwayDays={lowStockRunwayDays}
      />
    </div>
  );
}

/**
 * Constant-height placeholder for the compliance block, shown while the
 * per-card `/compliance` query is in flight or returns null. Without it a
 * card whose compliance has not yet resolved is ~5rem shorter than a sibling
 * whose compliance loaded, so the two cards in a 2-col grid row jump to
 * unequal heights (transiently on first paint, persistently for any med
 * whose endpoint returns null). The skeleton mirrors the bar's
 * footprint so the card body keeps a constant inventory and the action row
 * pins to the same baseline across the row.
 *
 * The streak-flame slot IS reserved (`min-h-4`, matching the loaded card's
 * always-mounted row) — the loaded card reserves it whether or not a streak
 * exists, so the skeleton must too or a resolving card would grow by one
 * row and shift the grid.
 */
export function MedicationComplianceSkeleton({
  lowStockRunwayDays = null,
}: {
  lowStockRunwayDays?: number | null;
}) {
  return (
    <div className="space-y-2.5">
      {/* Only the bars are a placeholder; the meta row below is real (the
          low-stock runway is independent of the in-flight compliance query),
          so a card that sits on the skeleton still surfaces low supply and
          announces it. */}
      <div className="space-y-2.5" aria-hidden>
        <div className="space-y-1.5">
          <div className="flex h-5 items-center justify-between">
            <span className="bg-muted h-4 w-20 rounded" />
            <span className="bg-muted h-4 w-9 rounded" />
          </div>
          <div className="bg-muted h-2 rounded" />
        </div>
      </div>
      <ComplianceMetaRow streak={0} lowStockRunwayDays={lowStockRunwayDays} />
    </div>
  );
}

/**
 * Settled empty state for a medication that has no local expected-dose grid.
 * Unlike an error, this is not retryable; unlike loading, it must never leave
 * the card on a skeleton. It holds the same one-row footprint as the other
 * compliance states, with the reason in the meta row, so card geometry
 * remains stable.
 */
export function MedicationComplianceNotApplicable({
  lowStockRunwayDays = null,
}: {
  lowStockRunwayDays?: number | null;
}) {
  const { t } = useTranslations();
  return (
    <div
      className="space-y-2.5"
      data-slot="medication-compliance-not-applicable"
    >
      <div className="space-y-1.5">
        <div className="flex h-5 items-center text-sm">
          <span className="text-muted-foreground min-w-0 truncate">
            {t("medications.complianceNotApplicable")}
          </span>
        </div>
        <div className="bg-muted/40 h-2 rounded" />
      </div>
      <ComplianceMetaRow
        streak={0}
        lowStockRunwayDays={lowStockRunwayDays}
        note={t("medications.complianceNotApplicableReason")}
      />
    </div>
  );
}

/**
 * Quiet error fallback for the compliance block, shown when the batched
 * `/api/medications/compliance` query failed after its retries. Mirrors
 * the skeleton's one-row footprint exactly (same `h-5` label lines, same
 * `h-2` bar slots, same gaps) so the card height never jumps between the
 * loading, loaded, and failed states. No bars are drawn — a failed read
 * must not paint a 0 % adherence — just one muted notice line with a small
 * retry affordance that refetches the shared query for every card at once.
 */
export function MedicationComplianceError({
  onRetry,
  lowStockRunwayDays = null,
}: {
  onRetry: () => void;
  lowStockRunwayDays?: number | null;
}) {
  const { t } = useTranslations();
  return (
    <div className="space-y-2.5">
      <div className="space-y-1.5">
        <div className="flex h-5 items-center justify-between gap-2 text-sm">
          <span className="text-muted-foreground min-w-0 truncate">
            {t("medications.complianceUnavailable")}
          </span>
          <InlineAction tone="muted" onClick={onRetry}>
            <RotateCw className="size-3" aria-hidden="true" />
            {t("common.retry")}
          </InlineAction>
        </div>
        <div className="bg-muted/40 h-2 rounded" />
      </div>
      {/* Meta-row parity with the loaded card + skeleton — still surfaces
          low supply even when the compliance read failed. */}
      <ComplianceMetaRow streak={0} lowStockRunwayDays={lowStockRunwayDays} />
    </div>
  );
}
