"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Activity,
  BrainCircuit,
  Flag,
  Footprints,
  Pill,
  Stethoscope,
  Waves,
} from "lucide-react";

import {
  ResponsiveSheet,
  sheetBodyHasUnsavedInput,
} from "@/components/ui/responsive-sheet";
import {
  ManualWorkoutForm,
  MeasurementForm,
  MedicationIntakeQuickAdd,
  MoodForm,
  SymptomEntryForm,
} from "@/components/dashboard/quick-entry-forms.lazy";
import { LifeEventForm } from "@/components/timeline/life-event-form.lazy";
import {
  MEASUREMENT_TYPES,
  measurementFormTypes,
} from "@/components/measurements/measurement-form-types";
import { useRecentEntryTypes } from "@/components/measurements/entry/use-entry-recall";
import { useTranslations } from "@/lib/i18n/context";
import { useAuth } from "@/hooks/use-auth";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import {
  admittedCaptureKind,
  CAPTURE_KIND_ORDER,
  visibleCaptureKinds,
  type CaptureKind,
} from "@/components/layout/capture-kinds";

/**
 * The center "Log" capture action (iOS parity — the bottom bar's
 * middle slot is a capture CTA, not a destination). It opens a small
 * picker that routes to four existing quick-entry surfaces:
 *
 *   - Measurement → `<MeasurementForm>` (the `/measurements` add form)
 *   - Medication  → `<MedicationIntakeQuickAdd>` (dashboard quick-add)
 *   - Mood        → `<MoodForm>` (the `/mood` add form, 5-face flow)
 *   - Workout     → `<ManualWorkoutForm>` (the workouts page's "Log workout")
 *   - Symptom     → `<SymptomEntryForm>` (one of the person's own symptoms,
 *                   v1.40; rides the illness module)
 *   - Life event  → `<LifeEventForm>` (v1.42; rides the opt-in timeline
 *                   module, own record only)
 *
 * The picker reuses each existing capture component rather than
 * rebuilding parallel forms.
 *
 * Nothing here orphans a route: the same surfaces remain reachable
 * from their own pages (`/measurements`, `/mood`, dashboard) and from
 * the More hub. The picker is an additional fast path, not a removal.
 *
 * The form sheet asks before a swipe-down, backdrop tap, Escape or Back
 * drops a half-filled form (`ResponsiveSheet`'s `dirty`), the same way the
 * dashboard quick-entry sheets do.
 *
 * The shell loads this module on demand (`capture-picker.lazy.tsx`). Which
 * kinds are offered is decided in `capture-kinds.ts`, which every page reads.
 */

const OPTION_CLASS =
  "border-border hover:bg-accent/40 focus-visible:ring-ring/50 flex min-h-14 items-center gap-3 rounded-lg border px-4 py-3 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none";

/**
 * One row of the chooser. A seizure is logged with the diary's timer, which
 * has to outlive any sheet, so that row opens the diary instead of a form.
 * A plain function, not a component, so the rows stay in the picker's own
 * element tree.
 */
function captureOption(
  option: {
    kind: CaptureKind;
    label: string;
    description: string;
    icon: typeof Activity;
    /** A quick row for one measurement type, beside the kind's own row. */
    measurementType?: string;
  },
  onChoose: () => void,
  onLeave: () => void,
) {
  const body = (
    <>
      <span className="bg-primary/10 text-primary flex h-9 w-9 shrink-0 items-center justify-center rounded-full">
        <option.icon className="h-5 w-5" aria-hidden="true" />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium">{option.label}</span>
        <span className="text-muted-foreground block text-xs">
          {option.description}
        </span>
      </span>
    </>
  );
  const testId = option.measurementType
    ? `capture-picker-measurement-${option.measurementType}`
    : `capture-picker-${option.kind}`;
  const key = option.measurementType ?? option.kind;
  return option.kind === "seizure" ? (
    <Link
      key={key}
      href="/seizures"
      data-testid={testId}
      onClick={onLeave}
      className={OPTION_CLASS}
    >
      {body}
    </Link>
  ) : (
    <button
      key={key}
      type="button"
      data-testid={testId}
      onClick={onChoose}
      className={OPTION_CLASS}
    >
      {body}
    </button>
  );
}

type Translate = ReturnType<typeof useTranslations>["t"];

interface CaptureOptionRow {
  kind: CaptureKind;
  label: string;
  description: string;
  icon: typeof Activity;
  measurementType?: string;
}

/**
 * Every row the chooser can show, in order: each kind, with the person's
 * recently logged measurement types as quick rows right under Measurement.
 */
function captureOptions(
  t: Translate,
  recentTypes: ReadonlyArray<string>,
): CaptureOptionRow[] {
  return [
    {
      kind: "measurement",
      label: t("nav.capture.measurement"),
      description: t("nav.capture.measurementDescription"),
      icon: Activity,
    },
    ...recentTypes.flatMap((type) => {
      const row = MEASUREMENT_TYPES.find((mt) => mt.value === type);
      return row
        ? [
            {
              kind: "measurement" as const,
              label: t(row.labelKey),
              description: t("nav.capture.recentMeasurementDescription"),
              icon: Activity,
              measurementType: type,
            },
          ]
        : [];
    }),
    {
      kind: "medication",
      label: t("nav.capture.medication"),
      description: t("nav.capture.medicationDescription"),
      icon: Pill,
    },
    {
      kind: "mood",
      label: t("nav.capture.mood"),
      description: t("nav.capture.moodDescription"),
      icon: Waves,
    },
    {
      kind: "symptom",
      label: t("nav.capture.symptom"),
      description: t("nav.capture.symptomDescription"),
      icon: Stethoscope,
    },
    {
      kind: "seizure",
      label: t("nav.capture.seizure"),
      description: t("nav.capture.seizureDescription"),
      icon: BrainCircuit,
    },
    {
      kind: "workout",
      label: t("nav.capture.workout"),
      description: t("nav.capture.workoutDescription"),
      icon: Footprints,
    },
    {
      kind: "lifeEvent",
      label: t("nav.capture.lifeEvent"),
      description: t("nav.capture.lifeEventDescription"),
      icon: Flag,
    },
  ];
}

export interface CapturePickerProps {
  /** Whether the picker chooser sheet is open. */
  open: boolean;
  /** Open-state setter for the chooser sheet. */
  onOpenChange: (open: boolean) => void;
  /**
   * v1.42 — the day the picker was opened from ("Capture for this day" in the
   * day view), `YYYY-MM-DD`. Every form starts on it. Omitted, they start now.
   */
  defaultDate?: string;
  /**
   * The kind to open straight away, skipping the chooser: the tab bar's plus
   * on a domain page opens that domain's form (`captureKindForPath`). A kind
   * the record does not offer falls back to the chooser.
   */
  direct?: CaptureKind | null;
}

/**
 * The line under a capture form's title. The intake sheet says what it
 * records, as the medications page's own "Log intake" sheet does; the other
 * forms speak for themselves.
 */
export function captureFormDescription(
  kind: CaptureKind | null,
  t: (key: string) => string,
): string | undefined {
  return kind === "medication"
    ? t("medications.intakeForm.description")
    : undefined;
}

export function CapturePicker({
  open,
  onOpenChange,
  defaultDate,
  direct = null,
}: CapturePickerProps) {
  const { t } = useTranslations();
  const capabilities = useRecordCapabilities();
  const { user } = useAuth();
  const offered = visibleCaptureKinds(
    capabilities,
    CAPTURE_KIND_ORDER,
    user?.modules,
  );
  const [kind, setKind] = useState<CaptureKind | null>(null);
  // The type a quick row opened the measurement form on.
  const [measurementType, setMeasurementType] = useState<string | undefined>(
    undefined,
  );
  // The two or three types the person logs by hand most recently, each a
  // row of its own under Measurement, so a morning weight + blood pressure
  // routine skips the type list.
  const recentTypes = useRecentEntryTypes(
    measurementFormTypes(user?.modules).map((mt) => mt.value),
    open && offered.includes("measurement"),
  );
  // Re-derived on every render, never latched: the offer can shrink under a
  // sheet that is already open. See `admittedCaptureKind`.
  // Opened from a domain page: that page's form, no chooser. Held while the
  // picker is open, so it closes with the form.
  const directKind = open ? admittedCaptureKind(direct, offered) : null;
  const openKind = admittedCaptureKind(kind, offered) ?? directKind;
  const [footerEl, setFooterEl] = useState<HTMLDivElement | null>(null);

  function chooseKind(next: CaptureKind, type?: string) {
    if (!offered.includes(next)) return;
    setMeasurementType(type);
    // Close the chooser first, then open the form sheet so only one
    // bottom-sheet is mounted at a time (no stacked backdrops).
    onOpenChange(false);
    setKind(next);
  }

  function closeForm() {
    setKind(null);
    if (directKind !== null) onOpenChange(false);
  }

  function handleFormOpenChange(next: boolean) {
    if (!next) closeForm();
  }

  const allOptions = captureOptions(t, recentTypes);
  const options = allOptions.filter((opt) => offered.includes(opt.kind));

  // One title per kind, the same verb phrase the dashboard's add menu
  // shows, so the sheet names what is being logged wherever it opens from.
  const formTitleByKind: Record<CaptureKind, string> = {
    measurement: t("dashboard.quickAddMeasurement"),
    medication: t("dashboard.quickAddMedicationIntake"),
    mood: t("dashboard.quickAddMood"),
    symptom: t("dashboard.quickAddSymptom"),
    // Never shown: the seizure choice navigates instead of opening a form.
    seizure: t("nav.capture.seizure"),
    workout: t("dashboard.quickAddWorkout"),
    lifeEvent: t("dashboard.quickAddLifeEvent"),
  };
  // `openKind === null` keeps the form sheet closed (the title is unread
  // then); the mood label is the harmless default.
  const formTitle = openKind
    ? formTitleByKind[openKind]
    : t("dashboard.quickAddMood");

  return (
    <>
      {/* The capture-kind chooser. */}
      <ResponsiveSheet
        open={open && directKind === null}
        onOpenChange={onOpenChange}
        title={t("nav.capture.title")}
      >
        <div
          className="grid grid-cols-1 gap-2"
          data-testid="capture-picker-options"
        >
          {options.map((opt) =>
            captureOption(
              opt,
              () => chooseKind(opt.kind, opt.measurementType),
              () => onOpenChange(false),
            ),
          )}
        </div>
      </ResponsiveSheet>

      {/* The chosen capture surface, reusing the existing form. */}
      <ResponsiveSheet
        open={openKind !== null}
        onOpenChange={handleFormOpenChange}
        dirty={sheetBodyHasUnsavedInput}
        title={formTitle}
        description={captureFormDescription(openKind, t)}
        footer={<div ref={setFooterEl} className="flex w-full" />}
      >
        {openKind === "measurement" && (
          <MeasurementForm
            onSuccess={closeForm}
            onCancel={closeForm}
            footerSlot={footerEl}
            defaultDate={defaultDate}
            defaultType={measurementType}
            chain
          />
        )}
        {openKind === "medication" && (
          <MedicationIntakeQuickAdd
            onSuccess={closeForm}
            onCancel={closeForm}
            footerSlot={footerEl}
            defaultDate={defaultDate}
          />
        )}
        {openKind === "workout" && (
          <ManualWorkoutForm
            onSuccess={closeForm}
            onCancel={closeForm}
            footerSlot={footerEl}
            defaultDate={defaultDate}
          />
        )}
        {openKind === "symptom" && (
          <SymptomEntryForm
            onSuccess={closeForm}
            onCancel={closeForm}
            footerSlot={footerEl}
            defaultDate={defaultDate}
          />
        )}
        {openKind === "lifeEvent" && (
          <LifeEventForm
            onSuccess={closeForm}
            onCancel={closeForm}
            footerSlot={footerEl}
            defaultDate={defaultDate}
          />
        )}
        {openKind === "mood" && (
          <MoodForm
            onSuccess={closeForm}
            onCancel={closeForm}
            footerSlot={footerEl}
            defaultDate={defaultDate}
          />
        )}
      </ResponsiveSheet>
    </>
  );
}
