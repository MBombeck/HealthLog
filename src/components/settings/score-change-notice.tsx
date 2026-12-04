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
 * Two notes ride one key, told apart by the account's own recipe version.
 *
 *   - **Version 0** — nobody has chosen yet. The note says that what
 *     counts is now decided here. It is the one-time note for accounts
 *     that existed before the choice did, and it is written to be true for
 *     a fresh account as well, because the stored recipe cannot tell the
 *     two apart and inventing a distinction from the account's age would
 *     be guessing.
 *   - **Version 1 and up** — the person changed what counts, on a date
 *     the recipe records. The note names the date and the one thing the
 *     change does to the history: the weekly change pauses.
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
  const kind = configVersion >= 1 ? "changed" : "upgrade";
  const parsed = changedAt ? new Date(changedAt) : null;
  const dateLabel =
    parsed && !Number.isNaN(parsed.getTime()) ? fmt.date(parsed) : null;

  // Written out rather than assembled from the discriminator so the i18n
  // call-site guard can see every key this component can reach.
  const title =
    kind === "changed"
      ? t("settings.sections.score.notice.changed.title")
      : t("settings.sections.score.notice.upgrade.title");

  return (
    <ScoreNoticeRow
      slot="score-change-notice"
      kind={kind}
      title={title}
      // What the change does to the history is the one consequence the page
      // does not show, so it stays, after the date the recipe records.
      meta={
        kind === "changed" ? (
          <span className="flex flex-wrap gap-x-3">
            {dateLabel ? <span>{dateLabel}</span> : null}
            <span>{t("settings.sections.score.notice.changed.paused")}</span>
          </span>
        ) : undefined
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
