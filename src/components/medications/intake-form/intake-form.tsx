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

import { Label } from "@/components/ui/label";
import { DateTimeField } from "@/components/ui/date-time-field";
import { NativeSelect } from "@/components/ui/native-select";
import { Segmented } from "@/components/ui/segmented";
import { SwitchRow } from "@/components/ui/switch-row";
import { MedicationNote } from "@/components/medications/medication-note";
import { useFormTimezone } from "@/hooks/use-form-timezone";
import { makeFormatters } from "@/lib/format-locale";
import {
  useDateFormatPreference,
  useTimeFormatPreference,
  useTranslations,
} from "@/lib/i18n/context";
import { IntakeDoseField } from "@/components/medications/intake-form/intake-dose-field";
import { formatDose } from "@/lib/medications/format-dose";
import { doseToOffer } from "@/lib/medications/plan-amount";
import {
  slotDoseText,
  slotDoseValue,
  storedDoseText,
} from "@/lib/medications/slot-dose-text";
import {
  DOSE_STATE_TERM,
  doseTranslator,
} from "@/lib/medications/dose-state/terms";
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
 * A schedule as the form reads it: only to tell whether all of them take one
 * amount. Which slots a day has, and the amount of each, comes from the
 * server's ledger (`useIntakeDaySlots`).
 */
export interface IntakeFormSchedule {
  dose?: string | null;
  unitsPerDose?: number | null;
  scheduleType?: string | null;
  rollingIntervalDays?: number | null;
  timesOfDay?: string[];
}

export interface IntakeFormMedication {
  id: string;
  name: string;
  dose: string;
  unitsPerDose?: number | null;
  note?: string | null;
  deliveryForm?: string | null;
  schedules: IntakeFormSchedule[];
  asNeeded?: boolean;
  /** The sites the server offers for this medication (#1784); none hides the field. */
  offeredInjectionSites?: string[] | null;
}

/** The sites the form offers for a medication, as the server resolved them. */
function offeredSites(
  medication: IntakeFormMedication | undefined,
): InjectionSiteKey[] {
  return (medication?.offeredInjectionSites ?? []) as InjectionSiteKey[];
}

/** Without a planned dose no take is an extra one. */
function hasPlan(medication: IntakeFormMedication | undefined): boolean {
  return (
    medication?.asNeeded !== true &&
    (medication?.schedules ?? []).some((s) => s.scheduleType !== "PRN")
  );
}

export type IntakeOutcome = "taken" | "skipped";

/** The form's state for one medication (picked or fixed). */
export function useIntakeFormState({
  medication,
  initialTakenAt,
  initialOutcome = "taken",
  initialSlotAt,
}: {
  medication: IntakeFormMedication | undefined;
  initialTakenAt?: string;
  initialOutcome?: IntakeOutcome;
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
  const [outcome, setOutcome] = useState<IntakeOutcome>(initialOutcome);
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
    schedules: medication?.schedules,
  });
  const skipped = outcome === "skipped";
  // A skip names the slot it skips: none is offered without one in reach.
  const skippable =
    attributeIntake({
      takenAt: takenAtInstant,
      slots,
      skipped: true,
      countNear,
      chosen,
    }).kind === "skip";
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
  // The configured dose: the amount of the slot the take counts for, as the
  // server resolved it, or the one an extra dose is booked with. Empty when it
  // cannot be named: a guess would be recorded as if the person had read it off
  // the plan.
  const { configuredDose, configuredText, doseHint } = useMemo(() => {
    const target =
      slotsStatus === "loading" || attribution.kind === "none"
        ? ({ kind: "unknown" } as const)
        : slotsStatus === "error"
          ? ({ kind: "unread" } as const)
          : attribution.kind === "extra"
            ? ({ kind: "extra" } as const)
            : ({ kind: "slot", slotDose: attribution.slot.slotDose } as const);
    const offered = medication ? doseToOffer(target, medication) : null;
    const value = slotDoseValue(offered, t, locale);
    return {
      configuredDose: value ?? "",
      configuredText: value === null ? "" : storedDoseText(offered),
      doseHint:
        value === null
          ? sentence(slotDoseText(offered, t, locale), locale)
          : "",
    };
  }, [medication, attribution, slotsStatus, t, locale]);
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
    outcome,
    setOutcome,
    // Without a dose in reach no skip is offered, but one the person asked for
    // stays a skip: it must never turn into a recorded take by itself.
    canSkip: skippable || skipped,
    /** Nothing to save without a readable time, or for a skip without a slot. */
    canSave: takenAtInstant !== "" && attribution.kind !== "none",
    slotsStatus,
    hasPlan: hasPlan(medication),
    dose,
    setDose: setDoseOverride,
    configuredDose,
    /** The configured dose the way it is stored, in no one's language. */
    configuredText,
    /** Why the dose starts empty, when the plan names another amount. */
    doseHint,
    countNear,
    setCountNear,
    attribution,
    /** The one plan is counted from the last dose: any take is its dose. */
    countsAnyTake:
      medication?.schedules.length === 1 &&
      medication.schedules[0]!.rollingIntervalDays != null,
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

/** The hint is worded to follow a name elsewhere; here it opens a line. */
const sentence = (text: string, locale: string) =>
  text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);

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
  // The amount the person saw and saved is written, an untouched one too: the
  // medication's dose can change without a step in its history, and then
  // nothing else says what this dose was.
  const doseTaken =
    trimmed === form.configuredDose.trim() ? form.configuredText : trimmed;
  return {
    skipped,
    takenAt: form.takenAtInstant,
    ...slotFieldsOf(form.attribution, form.countsAnyTake),
    ...(!skipped && doseTaken ? { doseTaken } : {}),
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
  hasPlan,
  countNear,
  onCountNear,
  countsAnyTake,
  idPrefix,
}: {
  attribution: SlotAttribution;
  /** The chosen time as an instant. */
  takenAt: string;
  /** The zone the form's time is written in. */
  timeZone: string;
  slotsStatus: DaySlotsStatus;
  /** False for an as-needed medication: no take of it is an extra one. */
  hasPlan: boolean;
  countNear: boolean;
  onCountNear: (next: boolean) => void;
  countsAnyTake: boolean;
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
        : attribution.kind === "none"
          ? t("medications.intakeForm.nothingToSkip")
          : attribution.kind === "slot"
            ? t("medications.intakeForm.countsFor", {
                time: timeOf(attribution.slot),
              })
            : attribution.kind === "late"
              ? // The switch above names the dose.
                t(
                  attribution.early
                    ? "medications.intakeForm.countsForEarly"
                    : "medications.intakeForm.countsForLate",
                )
              : attribution.kind === "skip"
                ? t("medications.intakeForm.skips", {
                    time: timeOf(attribution.slot),
                  })
                : attribution.kind === "extra" && !countsAnyTake
                  ? t(
                      hasPlan
                        ? "medications.intakeForm.extraDose"
                        : "medications.intakeForm.noPlan",
                    )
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
            {
              value: "taken",
              label: doseTranslator(
                t,
                medication?.deliveryForm,
              )(DOSE_STATE_TERM.taken),
            },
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
        <IntakeDoseField
          id={`${idPrefix}-dose`}
          testId={testIdPrefix ? `${testIdPrefix}-dose` : undefined}
          value={form.dose}
          seed={form.configuredDose}
          placeholder={form.configuredDose}
          hint={form.doseHint}
          onChange={form.setDose}
        />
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
        hasPlan={form.hasPlan}
        countNear={form.countNear}
        onCountNear={form.setCountNear}
        countsAnyTake={form.countsAnyTake}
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
