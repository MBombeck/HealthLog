"use client";

/**
 * The one intake form. The medications page's "Log an intake", the dose
 * history's "+ Entry" and the capture sheet's "Medication" used to be three
 * forms with three field sets: one had a slot picker and a skip switch but no
 * note of where the dose would count, one had no dose field and asked about
 * the slot after saving, one could not skip. All three now render these
 * fields, in this order, with these labels:
 *
 *   Medication (when the form is not opened from one) · Taken / Skipped ·
 *   Time · Dose · Injection site (when the server offers sites for the
 *   medication) · where it counts ("Counts for the 08:00 dose").
 *
 * The caller owns the frame (sheet, footer) and the submit button; the state
 * and the write live here.
 */

import { useMemo, useState } from "react";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DateTimeField } from "@/components/ui/date-time-field";
import { NativeSelect } from "@/components/ui/native-select";
import { Segmented } from "@/components/ui/segmented";
import { SwitchRow } from "@/components/ui/switch-row";
import { MedicationNote } from "@/components/medications/medication-note";
import { useFormTimezone } from "@/hooks/use-form-timezone";
import { NBSP } from "@/lib/format/unit-join";
import { makeFormatters } from "@/lib/format-locale";
import {
  useDateFormatPreference,
  useTimeFormatPreference,
  useTranslations,
} from "@/lib/i18n/context";
import { formatDose } from "@/lib/medications/format-dose";
import { DOSE_STATE_TERM } from "@/lib/medications/dose-state/terms";
import {
  describeInjectionSite,
  type InjectionSiteKey,
} from "@/lib/medications/injection-sites";
import { instantFromField, nowFieldValue } from "@/lib/tz/instant-field";
import {
  attributeIntake,
  slotFieldsOf,
  type SlotAttribution,
  type SlotForTake,
} from "./slot-attribution";
import { useIntakeDaySlots, type DaySlotsStatus } from "./use-intake-day-slots";

/**
 * A schedule as the form reads it: only to find the dose a slot names. Which
 * slots a day has comes from the server's ledger (`useIntakeDaySlots`).
 */
export interface IntakeFormSchedule {
  timesOfDay?: string[] | null;
  windowStart?: string | null;
  dose?: string | null;
}

export interface IntakeFormMedication {
  id: string;
  name: string;
  dose: string;
  note?: string | null;
  schedules: IntakeFormSchedule[];
  /** The sites the server offers for this medication (#1784); none hides the field. */
  offeredInjectionSites?: string[] | null;
}

/** The sites the form offers for a medication, as the server resolved them. */
function offeredSites(
  medication: IntakeFormMedication | undefined,
): InjectionSiteKey[] {
  return (medication?.offeredInjectionSites ?? []) as InjectionSiteKey[];
}

export type IntakeOutcome = "taken" | "skipped";

/** The form's state for one medication (picked or fixed). */
export function useIntakeFormState({
  medication,
  initialTakenAt,
  initialSlotAt,
}: {
  medication: IntakeFormMedication | undefined;
  initialTakenAt?: string;
  /**
   * The instant (ISO) of the dose the form is opened from. The form names
   * that dose and can skip it however far ahead it lies; a take still counts
   * for it only within six hours. Changing the time or the medication lets go
   * of it, and the form picks the dose by its own rule again.
   */
  initialSlotAt?: string;
}) {
  const { t, locale } = useTranslations();
  const timeZone = useFormTimezone();
  const [takenAt, setTakenAt] = useState(
    () => initialTakenAt ?? nowFieldValue(timeZone),
  );
  const [chosenAt, setChosenAt] = useState(initialSlotAt);
  const takenAtInstant = instantFromField(takenAt, timeZone) ?? "";
  const [outcome, setOutcome] = useState<IntakeOutcome>("taken");
  const [doseOverride, setDoseOverride] = useState<string | null>(null);
  const [countNear, setCountNear] = useState(true);
  const [injectionSite, setInjectionSite] = useState<InjectionSiteKey | "">("");

  const {
    status: slotsStatus,
    slots,
    chosen,
  } = useIntakeDaySlots({
    medicationId: medication?.id,
    takenAt: takenAtInstant,
    timeZone,
    chosenAt,
  });
  // A skip names the slot it skips; without one in reach (or before the day is
  // read) there is nothing to skip, so the outcome reads taken there.
  const canSkip =
    attributeIntake({
      takenAt: takenAtInstant,
      slots,
      skipped: true,
      countNear,
      chosen,
    }).kind === "skip";
  const effectiveOutcome: IntakeOutcome =
    outcome === "skipped" && canSkip ? "skipped" : "taken";
  const skipped = effectiveOutcome === "skipped";
  const attribution = useMemo(
    () =>
      attributeIntake({
        takenAt: takenAtInstant,
        slots,
        skipped,
        countNear,
        chosen,
      }),
    [takenAtInstant, slots, skipped, countNear, chosen],
  );
  // The configured dose: the dose of the schedule the take counts for, when
  // it names one (titration schedules differ per slot), else the medication's.
  // In words with a plain space, as a person would type it, so an untouched
  // field is never read as a dose that differs.
  const configuredDose = useMemo(() => {
    const words = (dose: string) =>
      formatDose(dose, t, locale).replaceAll(NBSP, " ");
    if (!medication) return "";
    const slotHm =
      attribution.kind === "slot" || attribution.kind === "late"
        ? attribution.slot.slotHm
        : null;
    if (slotHm) {
      const schedule = medication.schedules.find((s) =>
        s.timesOfDay && s.timesOfDay.length > 0
          ? s.timesOfDay.includes(slotHm)
          : s.windowStart === slotHm,
      );
      if (schedule?.dose) return words(schedule.dose);
    }
    return words(medication.dose ?? "");
  }, [medication, attribution, t, locale]);
  const dose = doseOverride ?? configuredDose;
  // A site only counts while the medication offers it.
  const site =
    injectionSite !== "" && offeredSites(medication).includes(injectionSite)
      ? injectionSite
      : null;

  return {
    /** The zone `takenAt` is written in. */
    timeZone,
    takenAt,
    setTakenAt: (next: string) => {
      if (next !== takenAt) setChosenAt(undefined);
      setTakenAt(next);
    },
    /** The chosen time as an instant (ISO), "" while it does not read. */
    takenAtInstant,
    outcome: effectiveOutcome,
    setOutcome,
    canSkip,
    slotsStatus,
    dose,
    setDose: setDoseOverride,
    configuredDose,
    countNear,
    setCountNear,
    attribution,
    injectionSite: site,
    setInjectionSite,
    /** A medication switch starts its dose and its site over. */
    resetForMedication: () => {
      setDoseOverride(null);
      setInjectionSite("");
      setChosenAt(undefined);
    },
  };
}

export type IntakeFormState = ReturnType<typeof useIntakeFormState>;

/** The POST body fields the form adds to `skipped` (time, slot, dose). */
export function intakeWriteOf(form: IntakeFormState): {
  skipped: boolean;
  takenAt: string;
  scheduledFor?: string;
  forceSlotInstant?: string;
  extraDose?: true;
  doseTaken?: string;
  injectionSite?: InjectionSiteKey;
} {
  const skipped = form.outcome === "skipped";
  const trimmed = form.dose.trim();
  const deviates =
    !skipped && trimmed.length > 0 && trimmed !== form.configuredDose.trim();
  return {
    skipped,
    takenAt: form.takenAtInstant,
    ...slotFieldsOf(form.attribution),
    ...(deviates ? { doseTaken: trimmed } : {}),
    ...(!skipped && form.injectionSite
      ? { injectionSite: form.injectionSite }
      : {}),
  };
}

/** The attribution in words, under the fields. */
function AttributionLine({
  attribution,
  takenAt,
  timeZone,
  slotsStatus,
  countNear,
  onCountNear,
  idPrefix,
}: {
  attribution: SlotAttribution;
  /** The chosen time as an instant. */
  takenAt: string;
  /** The zone the form's time is written in. */
  timeZone: string;
  slotsStatus: DaySlotsStatus;
  countNear: boolean;
  onCountNear: (next: boolean) => void;
  idPrefix: string;
}) {
  const { t, locale } = useTranslations();
  const timeFormat = useTimeFormatPreference();
  const dateFormat = useDateFormatPreference();
  const fmt = makeFormatters(locale, timeZone, timeFormat, dateFormat);
  // A dose of another day than the chosen one is named with its day. Day and
  // time are read off the instant by the clock of the time field: the plan's
  // own clock is another one in a record kept in another zone.
  const timeOf = ({ instant }: SlotForTake) => {
    const time = fmt.time(instant);
    const date = fmt.date(instant);
    return date === fmt.date(takenAt)
      ? time
      : t("medications.intakeForm.timeOnDay", { time, date });
  };
  const nearSlot =
    attribution.kind === "late"
      ? attribution.slot
      : attribution.kind === "extra"
        ? attribution.nearSlot
        : null;
  const text =
    slotsStatus === "loading"
      ? t("medications.intakeForm.scheduleLoading")
      : slotsStatus === "error" && attribution.kind === "extra"
        ? t("medications.intakeForm.scheduleUnavailable")
        : attribution.kind === "slot"
          ? t("medications.intakeForm.countsFor", {
              time: timeOf(attribution.slot),
            })
          : attribution.kind === "late"
            ? t(
                attribution.early
                  ? "medications.intakeForm.countsForEarly"
                  : "medications.intakeForm.countsForLate",
                { time: timeOf(attribution.slot) },
              )
            : attribution.kind === "skip"
              ? t("medications.intakeForm.skips", {
                  time: timeOf(attribution.slot),
                })
              : attribution.kind === "extra"
                ? t("medications.intakeForm.extraDose")
                : null;
  return (
    <div className="space-y-2" data-slot="intake-form-attribution">
      {nearSlot && (
        <SwitchRow
          label={t("medications.intakeForm.countNearLabel", {
            time: timeOf(nearSlot),
          })}
          id={`${idPrefix}-count-near`}
          checked={countNear}
          onCheckedChange={onCountNear}
          data-slot="intake-form-count-near"
        />
      )}
      {text && (
        <p
          className="text-muted-foreground text-xs"
          data-slot="intake-form-counts-for"
          data-kind={slotsStatus === "loading" ? "pending" : attribution.kind}
          data-slots={slotsStatus}
        >
          {text}
        </p>
      )}
    </div>
  );
}

/**
 * The fields. `medications` + `onMedicationChange` render the picker; omit
 * them for a form opened from one medication.
 */
export function IntakeFormFields({
  form,
  medication,
  medications,
  onMedicationChange,
  idPrefix,
  testIdPrefix,
  maxTakenAt,
  error = null,
}: {
  form: IntakeFormState;
  medication: IntakeFormMedication | undefined;
  medications?: readonly IntakeFormMedication[];
  onMedicationChange?: (id: string) => void;
  idPrefix: string;
  /** Prefix of the fields' `data-testid`s, for a caller's own e2e hooks. */
  testIdPrefix?: string;
  /** Latest selectable time (defaults to now; a dose is not logged ahead). */
  maxTakenAt?: string;
  /** The failed save's message, shown as the form's inline alert. */
  error?: string | null;
}) {
  const { t, locale } = useTranslations();
  const skipped = form.outcome === "skipped";
  // A day without an open slot has no dose to skip.
  const canSkip = form.canSkip;
  const sites = offeredSites(medication);

  return (
    <div className="space-y-4" data-slot="intake-form">
      {medications && onMedicationChange && (
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-medication`}>
            {t("medications.intakeForm.medicationLabel")}
          </Label>
          <NativeSelect
            id={`${idPrefix}-medication`}
            data-slot="intake-form-medication"
            data-testid={
              testIdPrefix ? `${testIdPrefix}-medication` : undefined
            }
            value={medication?.id ?? ""}
            onChange={(e) => {
              onMedicationChange(e.target.value);
              form.resetForMedication();
            }}
          >
            {!medication && (
              <option value="" disabled>
                {t("medications.intakeForm.choose")}
              </option>
            )}
            {medications.map((m) => (
              <option key={m.id} value={m.id}>
                {m.dose ? `${m.name} ${formatDose(m.dose, t, locale)}` : m.name}
              </option>
            ))}
          </NativeSelect>
          <MedicationNote note={medication?.note} slot="intake-form-note" />
        </div>
      )}

      {canSkip && (
        <Segmented
          label={t("medications.intakeForm.outcomeLabel")}
          mode="toggle"
          stretch
          slot="intake-form-outcome"
          options={[
            { value: "taken", label: t(DOSE_STATE_TERM.taken) },
            { value: "skipped", label: t(DOSE_STATE_TERM.skipped) },
          ]}
          value={form.outcome}
          onChange={(next) => form.setOutcome(next)}
        />
      )}

      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-taken-at`}>
          {t("medications.intakeForm.timeLabel")}
        </Label>
        <DateTimeField
          timeZone={form.timeZone}
          id={`${idPrefix}-taken-at`}
          data-testid={testIdPrefix ? `${testIdPrefix}-taken-at` : undefined}
          value={form.takenAt}
          max={maxTakenAt ?? nowFieldValue(form.timeZone)}
          onChange={(value) => form.setTakenAt(value)}
          required
        />
      </div>

      {!skipped && (
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-dose`}>
            {t("medications.intakeForm.doseLabel")}
          </Label>
          <Input
            id={`${idPrefix}-dose`}
            data-slot="intake-form-dose"
            data-testid={testIdPrefix ? `${testIdPrefix}-dose` : undefined}
            value={form.dose}
            // The configured dose the field starts on: the sheet's dirty
            // check reads it to tell an untouched dose from a typed one.
            data-seed={form.configuredDose}
            maxLength={50}
            onChange={(e) => form.setDose(e.target.value)}
            placeholder={form.configuredDose}
            autoComplete="off"
          />
        </div>
      )}

      {!skipped && sites.length > 0 && (
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-injection-site`}>
            {t("medications.intakeForm.injectionSiteLabel")}
          </Label>
          <NativeSelect
            id={`${idPrefix}-injection-site`}
            data-slot="intake-form-injection-site"
            data-testid={
              testIdPrefix ? `${testIdPrefix}-injection-site` : undefined
            }
            value={form.injectionSite ?? ""}
            onChange={(e) =>
              form.setInjectionSite(e.target.value as InjectionSiteKey | "")
            }
          >
            <option value="">–</option>
            {sites.map((site) => (
              <option key={site} value={site}>
                {t(describeInjectionSite(site))}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}

      <AttributionLine
        attribution={form.attribution}
        takenAt={form.takenAtInstant}
        timeZone={form.timeZone}
        slotsStatus={form.slotsStatus}
        countNear={form.countNear}
        onCountNear={form.setCountNear}
        idPrefix={idPrefix}
      />

      {error && (
        <p
          role="alert"
          className="text-destructive text-sm"
          data-slot="intake-form-error"
        >
          {error}
        </p>
      )}
    </div>
  );
}
