"use client";

/**
 * One questionnaire on the landing, as a card in the shape the medication and
 * check-up cards share: the medication card header (name, topic, question
 * count), the label and value lines, and the action pair at the foot.
 *
 * The card says when the questionnaire was last filled in and, when a
 * check-up reminder carries a cadence for it, when it is due. It never shows
 * the last score or its range: seeing the previous result right before
 * answering pulls the new answers toward it. The result stays behind the
 * secondary History action, which someone opens on purpose. The whole card
 * starts the questionnaire; the primary button is the same action for the
 * keyboard and for screen readers.
 */

import { Card, CardContent } from "@/components/ui/card";
import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import { MedicationCardHeader } from "@/components/medications/medication-card-header";
import type { MeasurementReminder } from "@/hooks/use-measurement-reminders";
import {
  useDisplayTimezone,
  useFormatters,
  useTranslations,
} from "@/lib/i18n/context";
import {
  calendarDaysUntil,
  isOverdueDue,
  relativeDueKey,
} from "@/lib/measurement-reminders/due-day";
import { INSTRUMENTS } from "@/lib/mental-health/instruments";
import { cn } from "@/lib/utils";

import type { AssessmentRow, InstrumentId } from "./types";

/** The questionnaire's own name, the same in every language. */
const CODE: Record<InstrumentId, string> = {
  PHQ9: "PHQ-9",
  GAD7: "GAD-7",
  WHO5: "WHO-5",
  SCI: "SCI",
};

export function InstrumentCard({
  instrument,
  last,
  reminder,
  now,
  reserveDue = false,
  canStart,
  onStart,
  onOpenHistory,
}: {
  instrument: InstrumentId;
  /** Most recent assessment for this instrument; only its date is shown. */
  last: AssessmentRow | undefined;
  /** The check-up reminder for this questionnaire, when one is set up. */
  reminder: MeasurementReminder | undefined;
  now: number;
  /**
   * Keep the due line's place on a card without a reminder, set when another
   * questionnaire on the page has one, so every card is one height.
   */
  reserveDue?: boolean;
  /** Whether the reader may fill it in (their own record). */
  canStart: boolean;
  onStart: () => void;
  onOpenHistory: () => void;
}) {
  const { t } = useTranslations();
  const def = INSTRUMENTS[instrument];
  const key = def.i18nKey;
  const lastDone = useLastDone(last?.takenAt, now);
  const displayTz = useDisplayTimezone();
  const due = reminder
    ? relativeDueKey(reminder.nextDueAt, now, displayTz)
    : null;
  const dueIsToday = due?.key === "measurementReminders.nextDue.today";
  const dueIsOverdue = due ? isOverdueDue(due) : false;

  return (
    <Card
      className="relative h-full gap-3 md:gap-3"
      data-slot="instrument-card"
      data-instrument={instrument}
    >
      <MedicationCardHeader
        name={CODE[instrument]}
        dose=""
        categoryLabel={t(`mentalHealth.topic.${key}`)}
        metricMeta={t("mentalHealth.card.questions", { count: def.itemCount })}
      />
      <CardContent className="flex h-full flex-col space-y-3.5">
        <div className="space-y-1.5 text-sm">
          {lastDone ? (
            <div
              className="text-muted-foreground flex items-baseline justify-between gap-3"
              data-slot="instrument-card-last"
            >
              <span className="min-w-0 flex-shrink truncate font-medium">
                {t("mentalHealth.card.lastTaken")}
              </span>
              <span className="text-foreground text-right">{lastDone}</span>
            </div>
          ) : (
            // A state of the record in the place of the date line, set
            // like the line's label so the cards keep one rhythm.
            <div
              className="text-muted-foreground font-medium"
              data-slot="instrument-card-never"
            >
              {t("mentalHealth.card.neverTaken")}
            </div>
          )}
          {!due && reserveDue ? (
            <div className="min-h-5" data-slot="instrument-card-due-place" />
          ) : null}
          {due && (
            <div
              className="text-muted-foreground flex items-baseline justify-between gap-3"
              data-slot="instrument-card-due"
            >
              <span className="min-w-0 flex-shrink truncate font-medium">
                {t("measurementReminders.nextDueLabel")}
              </span>
              <span
                className={cn(
                  "text-right",
                  dueIsToday || dueIsOverdue
                    ? cn(
                        "font-medium",
                        dueIsOverdue ? "text-warning" : "text-foreground",
                      )
                    : "text-foreground",
                )}
              >
                {t(due.key, { days: due.days })}
              </span>
            </div>
          )}
        </div>

        <div className="mt-auto">
          <ActionPair pairClassName="w-full">
            <Button
              type="button"
              variant="outline"
              // Above the card-wide start target; disabled, it still holds
              // the tap rather than passing it on to the start.
              className="relative z-10 disabled:pointer-events-auto"
              onClick={onOpenHistory}
              disabled={!last}
              aria-label={`${t("mentalHealth.card.history")}, ${t(`mentalHealth.instrument.${key}`)}`}
              data-slot="instrument-card-history"
            >
              {t("mentalHealth.card.history")}
            </Button>
            {canStart ? (
              <Button
                type="button"
                // The card-wide target: the whole card starts it.
                className="after:absolute after:inset-0 after:rounded-xl after:content-['']"
                onClick={onStart}
                aria-label={`${t("mentalHealth.card.fill")}, ${t(`mentalHealth.instrument.${key}`)}`}
                data-slot="instrument-card-start"
              >
                {t("mentalHealth.card.fill")}
              </Button>
            ) : null}
          </ActionPair>
        </div>
      </CardContent>
    </Card>
  );
}

/**
 * When it was last filled in, the one form a past moment takes: "Today,
 * 08:30", "Yesterday, 20:00", otherwise the date in the person's format. The
 * due line beside it is the relative one. Days are counted on the profile
 * clock.
 */
function useLastDone(takenAt: string | undefined, now: number): string | null {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const displayTz = useDisplayTimezone();
  if (!takenAt) return null;
  const taken = new Date(takenAt);
  if (Number.isNaN(taken.getTime())) return null;
  const daysAgo = -calendarDaysUntil(taken, new Date(now), displayTz);
  if (daysAgo <= 0) return `${t("medications.today")}, ${fmt.time(taken)}`;
  if (daysAgo === 1) {
    return `${t("medications.yesterday")}, ${fmt.time(taken)}`;
  }
  return fmt.date(taken);
}
