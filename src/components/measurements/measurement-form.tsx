"use client";

import { localDateTimeValue } from "@/components/day/prefill";
import {
  useActiveRecordName,
  useRecordCapabilities,
} from "@/hooks/use-record-capabilities";
import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { FieldGroup } from "@/components/ui/field-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { showEntrySavedToast } from "@/components/forms/entry-saved-toast";
import { removeSavedMeasurements } from "@/components/forms/entry-undo";
import { useFormTimezone } from "@/hooks/use-form-timezone";
import { useTranslations } from "@/lib/i18n/context";
import { useUnitDisplay } from "@/hooks/use-unit-display";
import { useAuth } from "@/hooks/use-auth";
import { resolveGlucoseUnit } from "@/lib/glucose";
import { durationEntryUnit } from "@/lib/measurements/entry-units";
import { defaultGlucoseContext } from "@/lib/measurements/glucose-context-default";
import {
  nextUsualType,
  orderByRecent,
} from "@/lib/measurements/recent-entry-types";
import { parseDurationEntry } from "@/lib/measurements/parse-duration";
import {
  invalidateKeys,
  measurementDependentKeys,
  refetchInactiveDailyReads,
} from "@/lib/query-keys";
import { ApiError } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import { useIdempotentPost } from "@/lib/api/use-idempotent-post";

import { DurationReadAs } from "./duration-read-as";
import { papFieldId, PapNightFields } from "./entry/pap-night-fields";
import { usePapNightEntry } from "./entry/use-pap-night-entry";
import { useEntryType } from "./entry/use-entry-type";
import { LastValueDeviation } from "./entry/last-value-line";
import { MeasurementEntryFields } from "./entry/measurement-entry-fields";
import {
  readSingleEntry,
  useMeasurementEntryAssist,
} from "./entry/use-measurement-entry-assist";
import {
  MEASUREMENT_TYPES,
  measurementFormTypes,
} from "./measurement-form-types";
import type { GlucoseContextValue } from "./glucose-context-select";
import { ketoneFingerstickBatch } from "./ketone-fingerstick";
import {
  BloodPressureFields,
  bloodPressureBatch,
  MeasurementFormFooter,
  PairedGlucoseField,
} from "./measurement-form-parts";
import {
  PAP_NIGHT_LABEL_KEY,
  type PapNightDraft,
} from "@/lib/sleep/pap-night-entry";
import { isPapType } from "@/lib/sleep/pap-nights";
import { instantFromField, nowFieldValue } from "@/lib/tz/instant-field";

interface MeasurementFormProps {
  onSuccess?: () => void;
  onCancel?: () => void;
  defaultType?: string;
  /**
   * v1.42 — a calendar day (`YYYY-MM-DD`) to start the date on, when the
   * form is opened from that day. Defaults to now.
   */
  defaultDate?: string;
  /**
   * v1.4.27 — when the form is mounted inside a
   * `<ResponsiveSheet>` the caller passes the sheet's footer slot
   * element here. The form's action-row (kebab + Cancel + Save) is
   * portalled into that slot so the bottom-sheet branch can
   * sticky-pin it; the Save button stays associated with the logical
   * `<form>` via the HTML `form` attribute.
   */
  footerSlot?: HTMLElement | null;
  /**
   * Offer "Save and next value": save, keep the form open, clear the value
   * and move on to the next type the person usually logs. For the capture
   * sheets; a form whose save completes something else (a reminder, an
   * onboarding step) leaves it off.
   */
  chain?: boolean;
  /** Focus the first value field on mount (default). */
  autoFocus?: boolean;
}

/** What the create route answers: the stored row, or the rows of a batch. */
/**
 * Why a save failed. `nightOf` names the record of a refused night: a value
 * its owner deleted cannot be seen from the form, only refused.
 */
function saveErrorText(
  err: unknown,
  t: ReturnType<typeof useTranslations>["t"],
  nightOf: string | null,
): string {
  return nightOf &&
    err instanceof ApiError &&
    err.meta?.errorCode === "sharing.not_permitted"
    ? t("recordSharing.delegate.addOnlyNote", { name: nightOf })
    : localizedApiError(err, t, "measurements.saveError");
}

type SavedRow = { id: string; syncVersion?: number };
type SavedRows = SavedRow | SavedRow[];

/**
 * The instant an entry is saved at. The field knows minutes only; an entry
 * left at "now" keeps its seconds, so a second blood-pressure reading in the
 * same minute is never refused as the same instant.
 */
function entryInstant(field: string, timeZone: string): string | null {
  return field === nowFieldValue(timeZone)
    ? new Date().toISOString()
    : instantFromField(field, timeZone);
}

/** The field that takes the focus when "Next value" moves on to `type`. */
function firstFieldId(type: string): string {
  if (type === "BLOOD_PRESSURE") return "sys";
  return isPapType(type) ? papFieldId(type) : "value";
}

export function MeasurementForm({
  onSuccess,
  onCancel,
  defaultType,
  footerSlot,
  defaultDate,
  chain = false,
  autoFocus = true,
}: MeasurementFormProps) {
  const { t, locale } = useTranslations();
  const timeZone = useFormTimezone();
  const { canManageDomain } = useRecordCapabilities();
  const recordName = useActiveRecordName();
  const queryClient = useQueryClient();
  const post = useIdempotentPost();
  const unitDisplay = useUnitDisplay();
  const { user } = useAuth();
  // Stored in mg/dL, asked and shown in the unit the account chose. Without
  // the way back "5.5" mmol/L would be filed as mg/dL, which the plausibility
  // band accepts and every surface reads as a severe hypo.
  const glucoseUnit = resolveGlucoseUnit(user?.glucoseUnit);

  // Normalize legacy BP types to combined mode
  const normalizedDefault =
    defaultType === "BLOOD_PRESSURE_SYS" || defaultType === "BLOOD_PRESSURE_DIA"
      ? "BLOOD_PRESSURE"
      : defaultType;

  // Only types whose module is on. A default, a deep link or the last-used
  // type that is switched off falls back to the first offered type.
  const moduleTypes = measurementFormTypes(user?.modules);
  const [value, setValue] = useState("");
  const [valueError, setValueError] = useState<string | null>(null);
  const [sysBp, setSysBp] = useState("");
  const [diaBp, setDiaBp] = useState("");
  const [pulse, setPulse] = useState("");
  const [nightDraft, setNightDraft] = useState<PapNightDraft>({});
  const { type, setType } = useEntryType(
    moduleTypes.map((mt) => mt.value),
    normalizedDefault,
    [value, sysBp, diaBp, pulse, ...Object.values(nightDraft)].some(Boolean),
  );
  // The four sleep apnea figures are one entry, whichever was picked.
  const isNightMode = isPapType(type);
  const night = usePapNightEntry({
    active: isNightMode,
    draft: nightDraft,
    setDraft: setNightDraft,
    defaultDate,
    timeZone,
    mayReplace: canManageDomain("measurements"),
  });
  // The glucose of a fingerstick entered with its ketones; optional.
  const [pairedGlucose, setPairedGlucose] = useState("");
  const [notes, setNotes] = useState("");
  const [measuredAt, setMeasuredAt] = useState(() =>
    localDateTimeValue(timeZone, defaultDate),
  );
  // Null until the person picks one: the shown context is then the default
  // for the reading's time (`defaultGlucoseContext`), not a fixed "fasting".
  const [pickedGlucoseContext, setGlucoseContext] =
    useState<GlucoseContextValue | null>(null);
  // Set by "Save and next value" for the one submit it starts.
  const chainNext = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Links the error banner to every required field for screen readers.
  const errorId = useId();
  const errorDescriptor = error ? errorId : undefined;

  // v1.4.27 — stable id so the portalled Save button can keep
  // its `<form>` association via the HTML `form` attribute.
  const formId = useId();

  const assist = useMeasurementEntryAssist({
    type,
    offered: moduleTypes.map((mt) => mt.value),
    value,
    sys: sysBp,
    dia: diaBp,
    unitDisplay,
    glucoseUnit,
  });
  // The person's recently logged types first, then the catalogue order.
  const offeredTypes = orderByRecent(moduleTypes, assist.recent);
  const glucoseContext =
    pickedGlucoseContext ??
    defaultGlucoseContext(measuredAt, timeZone, assist.history);
  const nextType = chain ? nextUsualType(assist.recent, type) : null;

  const typeInfo = MEASUREMENT_TYPES.find((t) => t.value === type);
  const isBpMode = type === "BLOOD_PRESSURE";
  const isGlucoseMode = type === "BLOOD_GLUCOSE";
  const isKetoneMode = type === "BLOOD_KETONES";
  // For a type with a metric/imperial transform the unit follows the user's
  // preference (kg↔lb, cm↔in, °C↔°F); everything else keeps its static
  // catalogue unit.
  const valueUnit = isGlucoseMode
    ? glucoseUnit
    : typeInfo
      ? unitDisplay.isTransformed(type)
        ? unitDisplay.unitFor(type)
        : "unitKey" in typeInfo
          ? t(typeInfo.unitKey)
          : typeInfo.unit
      : "";
  // A duration field (sleep, in hours) also reads "7:30" and "7h 30m"; the
  // hint under it says how the entry was understood.
  const durationUnit = durationEntryUnit(type);
  const durationRead =
    durationUnit !== null ? parseDurationEntry(value, durationUnit) : null;

  function clearEntry() {
    setValue("");
    setSysBp("");
    setDiaBp("");
    setPulse("");
    setPairedGlucose("");
    night.reset();
    setNotes("");
    setGlucoseContext(null);
  }

  function resetForm() {
    setType(normalizedDefault || null);
    clearEntry();
    setMeasuredAt(localDateTimeValue(timeZone, defaultDate));
    setError(null);
    setValueError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const goOn = chainNext.current;
    chainNext.current = false;
    setError(null);
    setLoading(true);

    try {
      let created: SavedRows;
      const timestamp = entryInstant(measuredAt, timeZone);
      if (timestamp === null) {
        setError(t("measurements.invalidTimestamp"));
        return;
      }

      if (isNightMode) {
        const read = night.read();
        if (read.rows.length === 0) {
          setError(read.error);
          return;
        }
        created = await post<SavedRows>("/api/measurements", read.rows);
      } else if (isBpMode) {
        const batch = bloodPressureBatch({
          sys: sysBp,
          dia: diaBp,
          pulse,
          measuredAt: timestamp,
          notes,
        });
        created = await post<SavedRows>("/api/measurements", batch);
      } else if (isKetoneMode) {
        const batch = ketoneFingerstickBatch({
          ketones: value,
          glucose: pairedGlucose,
          glucoseUnit,
          glucoseContext,
          measuredAt: timestamp,
          notes,
          locale,
        });
        if (!batch) {
          setError(t("measurements.saveError"));
          return;
        }
        created = await post<SavedRows>("/api/measurements", batch);
      } else {
        const read = readSingleEntry(type, value, {
          locale,
          unitDisplay,
          glucoseUnit,
        });
        if ("errorKey" in read) {
          if (read.atField) setValueError(t(read.errorKey));
          else setError(t(read.errorKey));
          return;
        }
        created = await post<SavedRows>("/api/measurements", {
          type,
          value: read.value,
          measuredAt: timestamp,
          notes: notes || undefined,
          ...(isGlucoseMode ? { glucoseContext } : {}),
        });
      }

      const savedValue = isNightMode
        ? undefined
        : isBpMode
          ? `${sysBp}/${diaBp} mmHg`
          : `${value.trim()} ${valueUnit}`.trim();
      const saved = Array.isArray(created) ? created : [created];
      const ids = saved.map((row) => row.id);
      // A later version than the first: another value was there before.
      const replaced = saved.some((row) => (row.syncVersion ?? 1) > 1);
      clearEntry();
      // v1.36.x — a delegate's receipt names the record.
      showEntrySavedToast({
        t,
        label: t(
          isNightMode
            ? PAP_NIGHT_LABEL_KEY
            : (typeInfo?.labelKey ?? "measurements.title"),
        ),
        value: savedValue,
        recordName,
        // Undo removes what was just written through the list's own bulk
        // delete; a delegate who may write but not delete gets no Undo, and
        // neither does a replaced night: deleting is not the value before.
        undo:
          canManageDomain("measurements") && !replaced
            ? async () => {
                await removeSavedMeasurements(ids);
                void invalidateKeys(queryClient, measurementDependentKeys);
                void refetchInactiveDailyReads(queryClient);
              }
            : undefined,
        // BP: systolic. A night of several figures is edited in this form.
        edit: { kind: "measurement", ids: isNightMode ? ids : ids.slice(0, 1) },
      });
      if (goOn && nextType) {
        setType(nextType);
        // The next field takes the focus, ready to type.
        setTimeout(() => {
          document.getElementById(firstFieldId(nextType))?.focus();
        }, 0);
      } else {
        onSuccess?.();
      }
      // The reading is stored; the sheet does not wait for every read that
      // shows it to come back.
      void invalidateKeys(queryClient, measurementDependentKeys);
      void refetchInactiveDailyReads(queryClient);
    } catch (err) {
      setError(saveErrorText(err, t, isNightMode ? recordName : null));
    } finally {
      setLoading(false);
    }
  }

  const footerNode = (
    <MeasurementFormFooter
      loading={loading}
      waiting={night.waiting}
      formId={formId}
      onReset={resetForm}
      onCancel={onCancel}
      onSaveNext={nextType ? () => (chainNext.current = true) : undefined}
      onSave={() => (chainNext.current = false)}
    />
  );

  return (
    <form id={formId} onSubmit={handleSubmit} className="space-y-4">
      <FieldGroup htmlFor="measurement-type" label={t("measurements.type")}>
        <Select
          value={type}
          onValueChange={(next) => {
            setType(next);
            setValueError(null);
          }}
        >
          <SelectTrigger id="measurement-type" className="w-full">
            <SelectValue>
              {isNightMode ? t(PAP_NIGHT_LABEL_KEY) : undefined}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {offeredTypes.map((mt) => (
              <SelectItem key={mt.value} value={mt.value}>
                {t(mt.labelKey)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldGroup>

      {isNightMode ? (
        <PapNightFields
          night={night}
          focusType={type}
          autoFocus={autoFocus}
          invalid={!!error}
          describedBy={errorDescriptor}
        />
      ) : (
        <MeasurementEntryFields
          unit={valueUnit}
          value={value}
          onValueChange={(next) => {
            setValue(next);
            setValueError(null);
          }}
          valueField={
            isBpMode ? (
              <BloodPressureFields
                sys={sysBp}
                dia={diaBp}
                pulse={pulse}
                onSys={setSysBp}
                onDia={setDiaBp}
                onPulse={setPulse}
                autoFocus={autoFocus}
                invalid={!!error}
                describedBy={errorDescriptor}
              />
            ) : undefined
          }
          valueHint={
            durationRead?.ok === true ? (
              <DurationReadAs minutes={durationRead.minutes} />
            ) : assist.deviates ? (
              <LastValueDeviation deviates />
            ) : null
          }
          valueError={valueError}
          // A duration also takes "7:30" and "7h 30m", which the decimal
          // keypad cannot type.
          inputMode={durationUnit !== null ? "text" : "decimal"}
          autoFocus={autoFocus}
          glucoseContext={
            isGlucoseMode || (isKetoneMode && pairedGlucose.trim() !== "")
              ? {
                  value: glucoseContext,
                  // The add form offers no "none": a reading typed in always
                  // says when it was taken.
                  onChange: (v) => v && setGlucoseContext(v),
                }
              : null
          }
          timeZone={timeZone}
          measuredAt={measuredAt}
          onMeasuredAtChange={setMeasuredAt}
          maxMeasuredAt={nowFieldValue(timeZone)}
          notes={notes}
          onNotesChange={setNotes}
          invalid={!!error}
          describedBy={errorDescriptor}
        >
          {isKetoneMode && (
            <PairedGlucoseField
              value={pairedGlucose}
              onChange={setPairedGlucose}
              unit={glucoseUnit}
              invalid={!!error}
              describedBy={errorDescriptor}
            />
          )}
        </MeasurementEntryFields>
      )}

      {error && (
        <div
          id={errorId}
          role="alert"
          aria-live="assertive"
          className="text-destructive text-sm"
        >
          {error}
        </div>
      )}

      {footerSlot ? createPortal(footerNode, footerSlot) : footerNode}
    </form>
  );
}
