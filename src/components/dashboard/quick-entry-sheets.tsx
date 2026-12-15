"use client";

/**
 * Quick-entry sheets for the dashboard: measurement, mood, and medication
 * intake behind the shared ResponsiveSheet primitive
 * (bottom-sheet on `<md`, centred Dialog on `md+`), which asks before a
 * dismissal drops typed input.
 *
 * Extracted from the dashboard page; the page keeps the open-state and
 * the quick-add menu that triggers each sheet.
 */
import { useState } from "react";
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
import { useTranslations } from "@/lib/i18n/context";
import {
  useRecordCapabilities,
  type RecordCapabilities,
  holdsOwnerRights,
} from "@/hooks/use-record-capabilities";
import type { ShareDomain } from "@/lib/sharing/scope";

export type QuickEntryDialog =
  | "measurement"
  | "mood"
  | "medicationIntake"
  | "symptom"
  | "workout"
  | "lifeEvent"
  | null;

/**
 * The section each sheet writes to; see the capture picker. `null` marks a
 * sheet whose route resolves the caller rather than the record, which no
 * grant reaches: a workout goes through the batch ingest, own record only.
 */
const QUICK_ENTRY_DOMAIN: Readonly<
  Record<NonNullable<QuickEntryDialog>, ShareDomain | null>
> = {
  measurement: "measurements",
  medicationIntake: "medications",
  mood: "mind",
  symptom: "illness",
  workout: null,
  // v1.42 — life events are written in one's own record only.
  lifeEvent: null,
};

/**
 * The sheet that may actually be on screen.
 *
 * `DashboardHeader` gates the menu items that set this state, and that was the
 * whole gate — so it held only for as long as the answer was already known.
 * `resolveRecordCapabilities(undefined)` reads as the caller's own record
 * until `/api/auth/me` settles, and the switch flow ends in a hard reload that
 * wipes the persisted cache, so a delegate's first paint carries all menu
 * items. One of them opened a sheet that then stayed open on a form the server
 * refuses.
 *
 * Re-deriving the open sheet from the current answer withdraws it instead.
 * Pure and exported so the rule can be pinned without a click.
 */
export function admittedQuickEntry(
  open: QuickEntryDialog,
  caps: Pick<RecordCapabilities, "canWriteDomain" | "inSharedRecord"> &
    Parameters<typeof holdsOwnerRights>[0],
): QuickEntryDialog {
  if (open === null) return open;
  const domain = QUICK_ENTRY_DOMAIN[open];
  // A sheet outside every section takes the owner rule (#1615).
  const admitted =
    domain === null ? holdsOwnerRights(caps) : caps.canWriteDomain(domain);
  return admitted ? open : null;
}

export function QuickEntrySheets({
  open,
  onClose,
  intakeMedicationId = null,
  intakeOpening = 0,
}: {
  open: QuickEntryDialog;
  onClose: () => void;
  /** The medication the intake sheet opens on; `null` for its own pick. */
  intakeMedicationId?: string | null;
  /** Changes on every opening, so the intake form starts fresh each time. */
  intakeOpening?: number;
}) {
  const { t } = useTranslations();
  const capabilities = useRecordCapabilities();
  // Re-derived on every render, never latched: the answer can arrive after the
  // sheet is already open. See `admittedQuickEntry`.
  const openSheet = admittedQuickEntry(open, capabilities);
  // v1.4.27 — DOM handles for the form action-row portal target
  // on each quick-entry sheet. The Sheet branch sticky-pins this slot.
  const [measurementFooterEl, setMeasurementFooterEl] =
    useState<HTMLDivElement | null>(null);
  const [moodFooterEl, setMoodFooterEl] = useState<HTMLDivElement | null>(null);
  // v1.4.37 — medication-intake quick-add lives on the same Sheet
  // primitive as the other two quick-entries; the form's action row is
  // portalled into this slot so Save / Cancel stay reachable above the
  // mobile soft keyboard.
  const [medicationIntakeFooterEl, setMedicationIntakeFooterEl] =
    useState<HTMLDivElement | null>(null);
  const [workoutFooterEl, setWorkoutFooterEl] = useState<HTMLDivElement | null>(
    null,
  );
  const [symptomFooterEl, setSymptomFooterEl] = useState<HTMLDivElement | null>(
    null,
  );
  const [lifeEventFooterEl, setLifeEventFooterEl] =
    useState<HTMLDivElement | null>(null);
  function handleQuickEntryOpenChange(nextOpen: boolean) {
    if (!nextOpen) onClose();
  }

  return (
    <>
      <ResponsiveSheet
        open={openSheet === "measurement"}
        onOpenChange={handleQuickEntryOpenChange}
        dirty={sheetBodyHasUnsavedInput}
        title={t("dashboard.quickAddMeasurement")}
        footer={<div ref={setMeasurementFooterEl} className="flex w-full" />}
      >
        <MeasurementForm
          onSuccess={onClose}
          onCancel={onClose}
          footerSlot={measurementFooterEl}
          chain
        />
      </ResponsiveSheet>
      <ResponsiveSheet
        open={openSheet === "mood"}
        onOpenChange={handleQuickEntryOpenChange}
        dirty={sheetBodyHasUnsavedInput}
        title={t("dashboard.quickAddMood")}
        footer={<div ref={setMoodFooterEl} className="flex w-full" />}
      >
        <MoodForm
          onSuccess={onClose}
          onCancel={onClose}
          footerSlot={moodFooterEl}
        />
      </ResponsiveSheet>
      {/* v1.4.37 — third Sheet: medication intake. Same
          ResponsiveSheet contract as the two above; the form's footer
          (Cancel + Save) portals into the sticky-pinned slot so it
          stays reachable above the soft keyboard on mobile. */}
      <ResponsiveSheet
        open={openSheet === "medicationIntake"}
        onOpenChange={handleQuickEntryOpenChange}
        dirty={sheetBodyHasUnsavedInput}
        title={t("dashboard.quickAddMedicationIntake")}
        description={t("dashboard.medicationIntakeQuickAdd.sheetDescription")}
        footer={
          <div ref={setMedicationIntakeFooterEl} className="flex w-full" />
        }
      >
        <MedicationIntakeQuickAdd
          key={intakeOpening}
          initialMedicationId={intakeMedicationId}
          onSuccess={onClose}
          onCancel={onClose}
          footerSlot={medicationIntakeFooterEl}
        />
      </ResponsiveSheet>

      {/* v1.40 — one occurrence of the person's own symptom. Mounted only
          while open, so every opening starts with "now" and nothing chosen. */}
      <ResponsiveSheet
        open={openSheet === "symptom"}
        onOpenChange={handleQuickEntryOpenChange}
        dirty={sheetBodyHasUnsavedInput}
        title={t("dashboard.quickAddSymptom")}
        description={t("symptoms.entry.sheetDescription")}
        footer={<div ref={setSymptomFooterEl} className="flex w-full" />}
      >
        {openSheet === "symptom" && (
          <SymptomEntryForm
            onSuccess={onClose}
            onCancel={onClose}
            footerSlot={symptomFooterEl}
          />
        )}
      </ResponsiveSheet>

      {/* Log a workout by hand. Mounted only while open, so every opening
          is a fresh form with its own external id. */}
      <ResponsiveSheet
        open={openSheet === "workout"}
        onOpenChange={handleQuickEntryOpenChange}
        dirty={sheetBodyHasUnsavedInput}
        title={t("dashboard.quickAddWorkout")}
        description={t("insights.workouts.manual.sheetDescription")}
        footer={<div ref={setWorkoutFooterEl} className="flex w-full" />}
      >
        {openSheet === "workout" && (
          <ManualWorkoutForm
            onSuccess={onClose}
            onCancel={onClose}
            footerSlot={workoutFooterEl}
          />
        )}
      </ResponsiveSheet>

      {/* v1.42 — a life event (the opt-in timeline module). Mounted only
          while open, so every opening starts from an empty draft. */}
      <ResponsiveSheet
        open={openSheet === "lifeEvent"}
        onOpenChange={handleQuickEntryOpenChange}
        dirty={sheetBodyHasUnsavedInput}
        title={t("dashboard.quickAddLifeEvent")}
        footer={<div ref={setLifeEventFooterEl} className="flex w-full" />}
      >
        {openSheet === "lifeEvent" && (
          <LifeEventForm
            onSuccess={onClose}
            onCancel={onClose}
            footerSlot={lifeEventFooterEl}
          />
        )}
      </ResponsiveSheet>
    </>
  );
}
