"use client";

/**
 * "A pillar stopped counting" — the settings half of the composition note.
 *
 * It sits beside `<ScoreChangeNotice>` rather than inside it because the two
 * answer different questions with different remedies. That one says the
 * rules or the recipe moved and the person is one tap from the rows that
 * decide the recipe. This one says the DATA moved: nobody changed anything,
 * a window rolled past its floor or a source went quiet, and the row for
 * that pillar on this page already shows what it is waiting for.
 *
 * Reasons are deliberately not repeated here. The insights panel states
 * them beside the number they explain, and the pillar rows below this card
 * carry the server's own verdict per pillar; a third copy on this surface
 * would be a third place to drift.
 *
 * Dismissal is per key and the key is the resulting SET, so acknowledging
 * this note holds until the set moves again — not until tomorrow.
 */

import { ScoreNoticeRow } from "@/components/settings/score-change-notice";
import { useTranslations } from "@/lib/i18n/context";
import { SCORE_PILLAR_LABEL_KEYS } from "@/lib/score-config/labels";
import type { ScorePillarId } from "@/lib/analytics/score/types";

export interface ScoreCompositionNoticeProps {
  /** Pillars that counted on the last stored day and do not count now. */
  left: ScorePillarId[];
  /** Pillars that count now and did not on the last stored day. */
  joined: ScorePillarId[];
  onDismiss: () => void;
  dismissing?: boolean;
}

export function ScoreCompositionNotice({
  left,
  joined,
  onDismiss,
  dismissing = false,
}: ScoreCompositionNoticeProps) {
  const { t } = useTranslations();

  function names(ids: ScorePillarId[]): string {
    return ids.map((id) => t(SCORE_PILLAR_LABEL_KEYS[id])).join(", ");
  }

  // Written out rather than assembled from a discriminator so the i18n
  // call-site guard can see every key this component can reach.
  const leftLine =
    left.length > 0
      ? t("settings.sections.score.notice.composition.left", {
          pillars: names(left),
        })
      : null;
  const joinedLine =
    joined.length > 0
      ? t("settings.sections.score.notice.composition.joined", {
          pillars: names(joined),
        })
      : null;

  // The pillar names are the content of this note, so they stay: one row,
  // the sentence above and what moved as its meta line.
  return (
    <ScoreNoticeRow
      slot="score-composition-notice"
      title={t("settings.sections.score.notice.composition.title")}
      meta={[leftLine, joinedLine].filter(Boolean).join(" ")}
      dismissLabel={t("settings.sections.score.notice.dismiss")}
      dismissing={dismissing}
      onDismiss={onDismiss}
    />
  );
}
