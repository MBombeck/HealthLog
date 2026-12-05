"use client";

/**
 * One pillar on the "what counts toward your Health Score" surface.
 *
 * The row carries the pillar's name, one line about where it currently
 * stands with the server, and the switch that decides whether it counts.
 * Nothing else: recording and showing are the modules screen's business,
 * and repeating them on every row was noise on a page about a third
 * question.
 *
 * A `SwitchRow`, so it has the height and the meta line of every other row
 * of a settings card. Presentation only. The parent owns the draft, the mutation and the
 * cache, so this stays a leaf a test can drive directly.
 */

import { SwitchRow } from "@/components/ui/switch-row";
import { useTranslations } from "@/lib/i18n/context";
import { SCORE_PILLAR_LABEL_KEYS } from "@/lib/score-config/labels";
import {
  showsWaitingForData,
  type ScoreConfigRow,
} from "@/lib/score-config/rows";

/**
 * The eligibility values that earn a line of their own, and their copy. A
 * pillar that counts says nothing: its switch is on, and "counts toward your
 * score" under every switch said what the switch already shows.
 */
const ELIGIBILITY_LINE_KEYS: Partial<
  Record<ScoreConfigRow["eligibility"], string>
> = {
  crisis: "settings.sections.score.state.crisis",
  read_failed: "settings.sections.score.state.readFailed",
};

export interface ScorePillarRowProps {
  row: ScoreConfigRow;
  /** Disables the switch while a save is in flight. */
  pending?: boolean;
  onToggle: (next: boolean) => void;
}

export function ScorePillarRow({
  row,
  pending = false,
  onToggle,
}: ScorePillarRowProps) {
  const { t } = useTranslations();
  const inputId = `score-pillar-${row.id}`;
  // "Selected, waiting for data" is checked first because it is the one
  // line that depends on the draft as well as on the server's verdict.
  const stateKey = showsWaitingForData(row)
    ? "settings.sections.score.state.waiting"
    : ELIGIBILITY_LINE_KEYS[row.eligibility];

  return (
    <div
      data-slot="score-pillar-row"
      data-pillar={row.id}
      data-domain={row.domain}
      data-counts={row.counts ? "true" : "false"}
      data-eligibility={row.eligibility}
    >
      <SwitchRow
        id={inputId}
        data-slot="score-pillar-switch"
        label={t(SCORE_PILLAR_LABEL_KEYS[row.id])}
        description={
          stateKey ? (
            <span
              data-slot="score-pillar-state"
              data-state={
                showsWaitingForData(row) ? "waiting" : row.eligibility
              }
            >
              {t(stateKey)}
            </span>
          ) : undefined
        }
        checked={row.counts}
        disabled={pending}
        onCheckedChange={(next) => onToggle(next)}
        aria-label={t("settings.sections.score.axis.countsFor", {
          pillar: t(SCORE_PILLAR_LABEL_KEYS[row.id]),
        })}
      />
    </div>
  );
}
