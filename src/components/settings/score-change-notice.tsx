"use client";

/**
 * The Health Score's "something about this number changed" note, rendered
 * for the first time.
 *
 * The machinery behind it shipped a while ago and has been raising,
 * persisting and evicting a notice that nothing ever drew: the report has
 * carried `algorithmNotice` for its whole life and no surface read it.
 * This is that renderer. It sits on the settings page rather than on the
 * hero because the note's whole subject is what counts toward the score,
 * and the person reading it is one tap from acting on it.
 *
 * It speaks only once the person changed what counts (recipe version 1 and
 * up), on a date the recipe records: it names the date and the one thing
 * the change does to the history, the weekly change pauses. An account
 * that never chose (version 0) gets no note; "what counts is now yours to
 * choose" was news about the page, not about the person's number.
 *
 * One row: one sentence, at most one meta line, and the button that
 * acknowledges it. The rest is the documentation's to explain, behind the
 * link under the card below.
 *
 * Dismissal is per key, so a dismissal of one version never silences the
 * next, and it survives a reload because the server holds it.
 */

import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { useFormatters, useTranslations } from "@/lib/i18n/context";

export interface ScoreChangeNoticeProps {
  /** The account's own recipe version. 0 while nobody has chosen. */
  configVersion: number;
  /** When the recipe last changed, ISO 8601, or null while it never has. */
  changedAt: string | null;
  /** Fired when the person acknowledges the note. */
  onDismiss: () => void;
  dismissing?: boolean;
}

export function ScoreChangeNotice({
  configVersion,
  changedAt,
  onDismiss,
  dismissing = false,
}: ScoreChangeNoticeProps) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  if (configVersion < 1) return null;
  const parsed = changedAt ? new Date(changedAt) : null;
  const dateLabel =
    parsed && !Number.isNaN(parsed.getTime()) ? fmt.date(parsed) : null;

  return (
    <ScoreNoticeRow
      slot="score-change-notice"
      kind="changed"
      title={t("settings.sections.score.notice.changed.title")}
      // What the change does to the history is the one consequence the page
      // does not show, so it stays, after the date the recipe records.
      meta={
        <span className="flex flex-wrap gap-x-3">
          {dateLabel ? <span>{dateLabel}</span> : null}
          <span>{t("settings.sections.score.notice.changed.paused")}</span>
        </span>
      }
      dismissLabel={t("settings.sections.score.notice.dismiss")}
      dismissing={dismissing}
      onDismiss={onDismiss}
    />
  );
}

/**
 * A one-time note about the score as one row of a card of its own: the
 * sentence, at most one meta line, and the button that acknowledges it.
 * `slot` names the card; its meta line and button are `<slot>-body` and
 * `<slot>-dismiss`.
 */
export function ScoreNoticeRow({
  slot,
  kind,
  title,
  meta,
  dismissLabel,
  dismissing,
  onDismiss,
}: {
  slot: string;
  kind?: string;
  title: string;
  meta?: ReactNode;
  dismissLabel: string;
  dismissing: boolean;
  onDismiss: () => void;
}) {
  return (
    <SettingsCard
      as="section"
      flush
      data-slot={slot}
      data-kind={kind}
      aria-label={title}
    >
      <SettingRows>
        <SettingRow
          // A button under a finger is 44 px; with the row's usual padding
          // it would push this one row past the 56 px of every other.
          className="py-1.5"
          label={title}
          meta={
            meta ? <span data-slot={`${slot}-body`}>{meta}</span> : undefined
          }
          trailing={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onDismiss}
              disabled={dismissing}
              data-slot={`${slot}-dismiss`}
            >
              {dismissing ? (
                <Loader2
                  aria-hidden="true"
                  className="size-3.5 animate-spin motion-reduce:animate-none"
                />
              ) : null}
              {dismissLabel}
            </Button>
          }
        />
      </SettingRows>
    </SettingsCard>
  );
}
