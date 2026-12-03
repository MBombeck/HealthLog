"use client";

import { ChevronDown, Pencil } from "lucide-react";

import { DeleteButton } from "@/components/data-list";
import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n/context";

import { MEASUREMENT_TYPE_SHORT_LABEL_KEYS } from "@/lib/measurements/type-label-keys";

import { MEASUREMENT_TYPE_LABEL_KEYS as TYPE_LABEL_KEYS } from "../measurement-list-meta";

import { isGroupedRow, type Measurement } from "./list-model";
import type { MeasurementRowDisplay } from "./use-measurement-row-display";

type Translate = ReturnType<typeof useTranslations>["t"];

/**
 * A type's name in the one-line form every list row uses (the glossary's
 * short form, "BMI", on the phone and the desktop alike), or the raw type for
 * one the catalogue does not know.
 */
export function typeLabel(type: string, t: Translate): string {
  const shortKey = (
    MEASUREMENT_TYPE_SHORT_LABEL_KEYS as Record<string, string | undefined>
  )[type];
  if (shortKey) return t(shortKey);
  return TYPE_LABEL_KEYS[type] ? t(TYPE_LABEL_KEYS[type]) : type;
}

/** What every row of either layout needs from the list around it. */
export interface MeasurementRowContext {
  canManage: boolean;
  /** The phone list's selection mode: rows show a checkbox and a tap selects. */
  selecting?: boolean;
  selectedIds: ReadonlySet<string>;
  expandedDayKeys: ReadonlySet<string>;
  toggleExpand: (dayKey: string) => void;
  navigateForType: (type: string) => void;
  startEdit: (m: Measurement) => void;
  onToggleRow: (id: string) => void;
  onDelete: (id: string) => void;
  display: MeasurementRowDisplay;
}

/** A row's grouping, selection and drill-down state. */
export function rowState(m: Measurement, rows: MeasurementRowContext) {
  const isGrouped = isGroupedRow(m);
  return {
    isGrouped,
    isSelected: rows.selectedIds.has(m.id),
    isExpanded: isGrouped
      ? rows.expandedDayKeys.has(m.dayKey as string)
      : false,
  };
}

/**
 * A score the server computes (recovery, strain, stress) offers neither
 * edit nor delete: its value is the engine's, the server refuses a changed
 * one on save, and the edit sheet has nothing of the person's to correct.
 * Readings from a device or a provider keep both: the server takes a note or
 * time edit on them, and a wrong scale reading has to be removable.
 */
export function isServerComputed(m: Pick<Measurement, "source">): boolean {
  return m.source === "COMPUTED";
}

/**
 * Sources whose sync writes a deleted row back. Each of these integrations
 * treats the provider as the source of truth for its own rows and clears
 * `deletedAt` when it reads the row again (the Withings, Nightscout and
 * Google Health upserts and the shared external reconciler the others write
 * through), so deleting such a row here lasts only until the next sync.
 */
const SYNC_REVIVED_SOURCES: ReadonlySet<string> = new Set([
  "WITHINGS",
  "WHOOP",
  "NIGHTSCOUT",
  "POLAR",
  "OURA",
  "GOOGLE_HEALTH",
  "GARMIN",
]);

/** The delete confirmation's text, saying so when a sync brings the row back. */
export function deleteConfirmDescription(
  m: Pick<Measurement, "source">,
  t: Translate,
): string {
  return SYNC_REVIVED_SOURCES.has(m.source)
    ? t("measurements.deleteConfirmDescriptionSynced")
    : t("measurements.deleteConfirmDescription");
}

/**
 * A row's controls: the chevron into a day's or night's samples for a
 * grouped row; edit (owner only) and delete for a reading, neither for a
 * computed score. The table's buttons are 40 px, the phone list's the large
 * icon size.
 */
export function MeasurementRowActions({
  m,
  rows,
  isGrouped,
  isExpanded,
  drilldownId,
  layout,
}: {
  m: Measurement;
  rows: MeasurementRowContext;
  isGrouped: boolean;
  isExpanded: boolean;
  drilldownId: string;
  layout: "desktop" | "mobile";
}) {
  const { canManage, toggleExpand, startEdit, onDelete } = rows;
  const { t } = useTranslations();
  const desktop = layout === "desktop";
  const size = desktop ? "icon" : "icon-lg";
  const className = desktop ? "h-10 w-10" : undefined;
  return isGrouped ? (
    <Button
      variant="ghost"
      size={size}
      className={className}
      data-testid="measurement-day-expand"
      onClick={() => toggleExpand(m.dayKey as string)}
      aria-expanded={isExpanded}
      aria-controls={drilldownId}
      aria-label={
        isExpanded ? t("measurements.collapseDay") : t("measurements.expandDay")
      }
    >
      <ChevronDown
        className={`h-4 w-4 transition-transform ${isExpanded ? "rotate-180" : ""}`}
      />
    </Button>
  ) : isServerComputed(m) ? null : (
    <>
      {canManage && (
        <Button
          variant="ghost"
          size={size}
          className={className}
          onClick={() => startEdit(m)}
          aria-label={t("common.edit")}
        >
          <Pencil className={desktop ? "h-3.5 w-3.5" : "h-4 w-4"} />
        </Button>
      )}
      <DeleteButton
        domain="measurements"
        iconClassName={desktop ? undefined : "h-4 w-4"}
        onConfirm={() => onDelete(m.id)}
        title={t("measurements.deleteConfirmTitle")}
        description={deleteConfirmDescription(m, t)}
      />
    </>
  );
}
