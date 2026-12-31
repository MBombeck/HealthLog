"use client";

/**
 * v1.5.5 — per-row Bearbeiten dialog on the detail-page
 * intake-history preview.
 *
 * Restores the row-level edit affordance the v1.5.4 flat-form
 * retirement displaced (I-1 §15). The dialog opens from the
 * intake-history kebab; fields are `takenAt` (datetime-local), the amount
 * of a taken dose and `skipped` (boolean). On save it PUTs
 * `/api/medications/{id}/intake/{eventId}` and fires the
 * medication cache bundle so the inline compliance tile + dashboard
 * chart converge in the same tick.
 *
 * v1.15.19 — date-typo guardrails on the edit path:
 * the picker is capped at "now" (mirrors the add dialog), the row's
 * scheduled slot renders under the input so the user sees what they
 * are editing against, and a non-blocking hint appears when the
 * picked time sits more than 48h from that slot. The former free-text
 * note field is gone — the API schema stripped it and nothing ever
 * persisted it (audit LOW-10), so the dialog no longer pretends.
 */

import { useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";
import { Loader2 } from "lucide-react";

import { FieldGroup } from "@/components/ui/field-group";
import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { DateTimeField } from "@/components/ui/date-time-field";
import { IntakeDoseField } from "@/components/medications/intake-form/intake-dose-field";
import { SwitchRow } from "@/components/ui/switch-row";
import { useFormTimezone } from "@/hooks/use-form-timezone";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { invalidateMedicationReads } from "@/lib/query-keys";
import { formatDose } from "@/lib/medications/format-dose";
import { apiPut } from "@/lib/api/api-fetch";
import {
  instantFieldValue,
  instantFromField,
  nowFieldValue,
} from "@/lib/tz/instant-field";

export interface IntakeEditDialogProps {
  medicationId: string;
  /** Event being edited; `null` closes the dialog. */
  event: {
    id: string;
    takenAt: string | null;
    skipped: boolean;
    /** The row's slot anchor, ISO — renders as the "Geplant" reference
     * and drives the far-from-slot hint. */
    scheduledFor?: string | null;
    /** The amount written with the dose; null when none was. */
    doseTaken?: string | null;
  } | null;
  onClose: () => void;
}

/** Past this gap between the picked time and the scheduled slot the
 * dialog surfaces the "check the date" hint — generous enough that a
 * genuinely late dose never nags, tight enough that a month-off typo
 * cannot pass silently. */
const FAR_FROM_SLOT_MS = 48 * 60 * 60 * 1000;

/** True when the picked instant sits more than 48h from the
 * row's scheduled slot. Unparseable or absent values never warn. */
export function isFarFromSlot(
  takenAt: string | null,
  scheduledFor: string | null | undefined,
): boolean {
  if (!takenAt || !scheduledFor) return false;
  const taken = new Date(takenAt);
  const slot = new Date(scheduledFor);
  if (Number.isNaN(taken.getTime()) || Number.isNaN(slot.getTime()))
    return false;
  return Math.abs(taken.getTime() - slot.getTime()) > FAR_FROM_SLOT_MS;
}

export function IntakeEditDialog(props: IntakeEditDialogProps) {
  // Re-mount the body whenever the event id flips so the form state
  // initialises from the row the user clicked. The wrapper is also
  // responsible for not rendering the dialog when `event` is null.
  if (!props.event) return null;
  return <IntakeEditDialogBody key={props.event.id} {...props} />;
}

function IntakeEditDialogBody({
  medicationId,
  event,
  onClose,
}: IntakeEditDialogProps) {
  const { t, locale } = useTranslations();
  const fmt = useFormatters();
  const timeZone = useFormTimezone();
  const queryClient = useQueryClient();
  const formId = useId();
  const [takenAt, setTakenAt] = useState(() =>
    event?.takenAt ? instantFieldValue(event.takenAt, timeZone) : "",
  );
  const [skipped, setSkipped] = useState(() => event?.skipped ?? false);
  // In the reader's words with plain spaces, as the form for a new dose.
  const recordedDose = event?.doseTaken
    ? formatDose(event.doseTaken, t, locale).replaceAll("\u00a0", " ")
    : "";
  const [dose, setDose] = useState(recordedDose);
  const [busy, setBusy] = useState(false);

  if (!event) return null;

  const takenAtInstant = instantFromField(takenAt, timeZone, event.takenAt);
  const scheduledFor = event.scheduledFor ?? null;
  const showFarHint = !skipped && isFarFromSlot(takenAtInstant, scheduledFor);

  async function save() {
    if (!event || busy) return;
    setBusy(true);
    try {
      const body = {
        skipped,
        takenAt: takenAtInstant,
        // Only an amount the person changed is sent, so correcting the time
        // leaves the recorded one alone. Empty takes it off.
        ...(!skipped &&
          dose.trim() !== recordedDose.trim() && {
            doseTaken: dose.trim() || null,
          }),
      };
      await apiPut(`/api/medications/${medicationId}/intake/${event.id}`, body);
      toast.success(t("common.saved"));
      onClose();
      // Editing today's dose (un-skip, retime) changes its due/taken state —
      // route through the blessed helper so the Today hero + dashboard clear
      // at once even when they are unmounted behind the detail page. Started,
      // not awaited: the edit names one row, so nothing here can be sent twice
      // while the reads catch up.
      void invalidateMedicationReads(queryClient);
    } catch (failure) {
      showErrorToast(t("medications.detail.intake.edit.failed"), {
        cause: failure,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveSheet
      open={!!event}
      onOpenChange={(open) => !open && onClose()}
      title={t("medications.detail.intake.edit.dialogTitle")}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            disabled={busy}
            aria-busy={busy || undefined}
          >
            {busy && (
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
            )}
            {t("medications.detail.intake.edit.save")}
          </Button>
        </>
      }
    >
      {/* v1.16.4 — a real form so Enter in the datetime field submits;
            the buttons carry explicit types so cancel never submits. */}
      <form
        id={formId}
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="space-y-3">
          <FieldGroup
            htmlFor="intake-edit-taken-at"
            label={t("medications.detail.intake.edit.takenAtLabel")}
          >
            <DateTimeField
              timeZone={timeZone}
              id="intake-edit-taken-at"
              value={takenAt}
              max={nowFieldValue(timeZone)}
              onChange={(value) => setTakenAt(value)}
              disabled={skipped}
            />
            {scheduledFor && (
              <p
                className="text-muted-foreground text-xs"
                data-slot="intake-edit-scheduled-hint"
              >
                {t("medications.detail.intake.edit.scheduledForHint", {
                  dateTime: fmt.dateTime(scheduledFor),
                })}
              </p>
            )}
            {/* Non-blocking: a 48h+ gap to the slot is almost always a
                date typo, but a deliberate far edit stays saveable. */}
            {showFarHint && (
              <p
                className="text-warning text-xs"
                data-slot="intake-edit-far-hint"
              >
                {t("medications.detail.intake.edit.farFromScheduledWarning")}
              </p>
            )}
          </FieldGroup>
          {!skipped && (
            <IntakeDoseField
              id="intake-edit-dose"
              value={dose}
              seed={recordedDose}
              onChange={setDose}
            />
          )}
          <SwitchRow
            label={t("medications.detail.intake.edit.skippedLabel")}
            id="intake-edit-skipped"
            checked={skipped}
            onCheckedChange={(checked) => setSkipped(checked)}
          />
        </div>
      </form>
    </ResponsiveSheet>
  );
}
