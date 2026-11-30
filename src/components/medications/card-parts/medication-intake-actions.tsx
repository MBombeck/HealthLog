import { BellRing } from "lucide-react";

import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import { InlineAction } from "@/components/ui/inline-action";
import {
  useDisplayTimezone,
  useFormatters,
  useTranslations,
} from "@/lib/i18n/context";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { DOSE_ACTION_TERM } from "@/lib/medications/dose-state/terms";
import type { TakeSlot } from "@/lib/medications/dose-state/pill";
import { userDayKey } from "@/lib/tz/format";

interface MedicationIntakeActionsProps {
  /** "take" | "skip" while the matching request is in flight, else null. */
  intakeLoading: string | null;
  /**
   * Record the displayed dose. The card binds the second `scheduledFor`
   * argument to the slot it is currently showing (v1.12.3), so the buttons
   * here just forward the skip flag.
   */
  onRecordIntake: (skipped: boolean) => void;
  /**
   * The slot the take records (`cardTakeSlot`), with an "early" line under the buttons
   * while that dose's window has not opened. When a take now would not count
   * for that dose (`binding: "extra"`), the button says it logs an extra
   * dose and the line says which dose it does not count for. Null keeps the
   * plain label.
   */
  slot?: TakeSlot | null;
  /**
   * The card's snooze ("Remind me later (30 min)") and its snoozed state,
   * from {@link useDoseSnooze}. Omitted where a snooze means nothing.
   */
  snooze?: {
    minutes: number;
    snoozedUntil: string | null;
    canSnooze: boolean;
    busy: boolean;
    snooze: () => void;
  } | null;
}

/**
 * Shared take / skip pair for the medication cards, laid out by the shared
 * `ActionPair` (44 px on a phone), the same pair the detail page shows.
 *
 * Extracted from the generic and GLP-1 cards so the action row is shared
 * structurally rather than kept byte-equivalent by hand.
 *
 * Both buttons carry a `data-slot`. They are the only controls on the card
 * that write, and their labels are translated copy — an e2e journey
 * addressing them by text would be asserting the translation, not the
 * control.
 */
export function MedicationIntakeActions({
  intakeLoading,
  onRecordIntake,
  slot = null,
  snooze = null,
}: MedicationIntakeActionsProps) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const tz = useDisplayTimezone();
  // v1.36.x — marking a dose taken or skipped is the verb the delegation was
  // written for. A read-only delegate sees the card and its schedule and no
  // action row; the card is otherwise unchanged.
  const { canWriteDomain } = useRecordCapabilities();
  const canRecordIntake = canWriteDomain("medications");
  if (!canRecordIntake) return null;

  // A clock time, with its day when it is not today.
  const instantLabel = (at: Date) =>
    userDayKey(at, tz) === userDayKey(new Date(), tz)
      ? fmt.time(at)
      : `${fmt.dateShortSmart(at)}, ${fmt.time(at)}`;
  const slotLabel = slot ? instantLabel(slot.at) : null;
  const extra = slot?.binding === "extra";
  const earlyHint = slot ? (
    extra ? (
      <p
        className="text-muted-foreground text-xs"
        data-slot="medication-intake-extra"
      >
        {t("medications.dose.extraHint", { time: slotLabel ?? "" })}
      </p>
    ) : slot.earlyFrom ? (
      <p
        className="text-muted-foreground text-xs"
        data-slot="medication-intake-early"
      >
        {t("medications.dose.earlyHint", {
          time: instantLabel(slot.earlyFrom),
        })}
      </p>
    ) : null
  ) : null;

  // The same pair as the detail page's today card: skip grey on the left,
  // take filled on the right, both one width, no icons. The slot's time is
  // already on the card's next-dose line, so the button keeps its one word.
  const buttons = (
    <ActionPair pairClassName={extra ? undefined : "w-full"}>
      <Button
        variant="outline"
        data-slot="medication-intake-skip"
        onClick={() => onRecordIntake(true)}
        disabled={!!intakeLoading}
        aria-busy={intakeLoading === "skip" || undefined}
      >
        {t(DOSE_ACTION_TERM.skip)}
      </Button>
      <Button
        data-slot="medication-intake-take"
        onClick={() => onRecordIntake(false)}
        disabled={!!intakeLoading}
        aria-busy={intakeLoading === "take" || undefined}
      >
        {extra
          ? t("medications.dose.action.takeExtra")
          : t(DOSE_ACTION_TERM.take)}
      </Button>
    </ActionPair>
  );

  if (!snooze || (!snooze.canSnooze && !snooze.snoozedUntil)) {
    return earlyHint ? (
      <div className="space-y-1">
        {buttons}
        {earlyHint}
      </div>
    ) : (
      buttons
    );
  }

  return (
    <div className="space-y-1">
      {buttons}
      {earlyHint}
      {/* The snooze rides under the two buttons: one length for every
          surface, named in the label, and the held state in its place once
          set, so a card never hides that the reminder was pushed back. */}
      {snooze.snoozedUntil ? (
        <p
          className="text-muted-foreground flex min-h-11 items-center gap-1.5 text-xs sm:min-h-9"
          data-slot="medication-snoozed"
        >
          <BellRing className="size-3.5 shrink-0" aria-hidden="true" />
          {t("medications.dose.state.snoozedUntil", {
            time: fmt.time(snooze.snoozedUntil),
          })}
        </p>
      ) : (
        <InlineAction
          tone="muted"
          size="xs"
          onClick={snooze.snooze}
          disabled={snooze.busy || !!intakeLoading}
          data-slot="medication-intake-snooze"
        >
          <BellRing className="size-3.5" aria-hidden="true" />
          {t(DOSE_ACTION_TERM.snooze, { minutes: snooze.minutes })}
        </InlineAction>
      )}
    </div>
  );
}
