import { BellRing, SkipForward } from "lucide-react";

import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
   * The slot the take records (`cardTakeSlot`), with an "early" line above
   * the buttons while that dose's window has not opened. When a take now
   * would not count for that dose (`binding: "extra"`), the button says it
   * logs an extra dose. Null keeps the plain label.
   */
  slot?: TakeSlot | null;
  /**
   * The card's snooze and its snoozed state, from {@link useDoseSnooze}.
   * While a reminder can be pushed back, the left button reads "Later" and
   * opens the two ways to put the dose off: remind again in N minutes, or
   * skip it. Omitted where a snooze means nothing.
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
 * The one action row of a medication card, in every state: two buttons, two
 * halves of the card's width, the last thing on the card. Left, grey, the
 * way to put the dose off ("Later" with snooze and skip while a reminder can
 * be pushed back, else "Skip"); right, filled, the take ("Take extra" while
 * no dose is due). Lines that belong to the row (the early line, the held
 * reminder) stand above it, so the rows of a grid line up and nothing sits
 * under the buttons.
 *
 * Shared by the generic and the GLP-1 card so the row is one structure
 * rather than two kept alike by hand.
 *
 * Every control carries a `data-slot`. They are the only controls on the
 * card that write, and their labels are translated copy: an e2e journey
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
  const extra = slot?.binding === "extra";
  const early = !!slot && !extra && !!slot.earlyFrom;
  const busy = !!intakeLoading;

  const skip = (
    <Button
      variant="outline"
      data-slot="medication-intake-skip"
      onClick={() => onRecordIntake(true)}
      disabled={busy}
      aria-busy={intakeLoading === "skip" || undefined}
    >
      {t(DOSE_ACTION_TERM.skip)}
    </Button>
  );

  return (
    <div className="space-y-2" data-slot="medication-intake-actions">
      {snooze?.snoozedUntil ? (
        <p
          className="text-muted-foreground flex items-center gap-1.5 text-xs"
          data-slot="medication-snoozed"
        >
          <BellRing className="size-3.5 shrink-0" aria-hidden="true" />
          {t("medications.dose.state.snoozedUntil", {
            time: fmt.time(snooze.snoozedUntil),
          })}
        </p>
      ) : null}
      {/* The same pair as the detail page's today card: grey on the left,
          the filled take on the right, both one width, no icons. The slot's
          time is already on the card's next-dose line, so the take keeps
          its one word; before the dose window opens the word says so
          ("Take early"), with no line above the pair, so every card in a
          row ends on its buttons. */}
      <ActionPair pairClassName="w-full">
        {snooze?.canSnooze ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                data-slot="medication-intake-later"
                disabled={busy || snooze.busy}
                aria-busy={intakeLoading === "skip" || undefined}
              >
                {t("medications.dose.action.later")}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              data-slot="medication-intake-later-menu"
            >
              <DropdownMenuItem
                data-slot="medication-intake-snooze"
                onSelect={snooze.snooze}
              >
                <BellRing className="mr-2 size-4" aria-hidden="true" />
                {t(DOSE_ACTION_TERM.snooze, { minutes: snooze.minutes })}
              </DropdownMenuItem>
              <DropdownMenuItem
                data-slot="medication-intake-skip"
                onSelect={() => onRecordIntake(true)}
              >
                <SkipForward className="mr-2 size-4" aria-hidden="true" />
                {t(DOSE_ACTION_TERM.skip)}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          skip
        )}
        <Button
          data-slot="medication-intake-take"
          data-early={early || undefined}
          title={
            early && slot?.earlyFrom
              ? t("medications.dose.earlyHint", {
                  time: instantLabel(slot.earlyFrom),
                })
              : undefined
          }
          onClick={() => onRecordIntake(false)}
          disabled={busy}
          aria-busy={intakeLoading === "take" || undefined}
        >
          {extra
            ? t("medications.dose.action.takeExtra")
            : early
              ? t("medications.dose.action.takeEarly")
              : t(DOSE_ACTION_TERM.take)}
        </Button>
      </ActionPair>
    </div>
  );
}
