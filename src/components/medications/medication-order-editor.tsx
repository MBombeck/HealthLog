"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ArrangeActions } from "@/components/settings/_arrange-actions";
import { ArrangeList } from "@/components/ui/arrange-list";
import { EmptyState } from "@/components/ui/empty-state";
import { reorderById } from "@/lib/insights-layout-reorder";
import { useTranslations } from "@/lib/i18n/context";
import { formatDose } from "@/lib/medications/format-dose";
import { runSaveMedicationListOrder } from "@/lib/queries/use-medication-list-layout";

/**
 * v1.16.10 — manual medication ordering, shared by BOTH /medications
 * views (cards + table). Reuses the dashboard / insights reorder
 * vocabulary: a vertical row list with a drag handle (@dnd-kit, pointer
 * + keyboard sensors) AND per-row up/down arrow buttons as the primary
 * keyboard surface, flushed by an explicit Save. The swap-and-renumber
 * logic is the shared `reorderById` helper the inline Insights edit
 * mode rides (the standalone extraction of the dashboard's
 * `reorderWidgets` contract), so the surfaces cannot drift.
 *
 * Hosted inline by the Medikamente settings section
 * (`/settings/medications`), exactly like the dashboard layout editor
 * lives under `/settings/dashboard` — the editor used to be a dialog on
 * the /medications page; the page header now links here instead.
 *
 * The editor mirrors the page's grouping: an Aktiv section and an
 * Inaktiv section (muted heading), each its own list, so a row can only move WITHIN its group — both views
 * pin inactive medications after the active block, and an order that
 * crossed the boundary could never render. Save persists the id order
 * (active ids first, then inactive ids) through
 * `PUT /api/medications/layout` (order-only, the stored view is
 * preserved server-side). Cancel and Save appear once a draft exists.
 */

export interface ReorderMedication {
  id: string;
  name: string;
  dose: string;
  active: boolean;
}

interface MedicationOrderEditorProps {
  /** The full list in its current effective order (active block first). */
  medications: ReorderMedication[];
}

/**
 * Saved-order composition: active ids always precede inactive ids,
 * matching the render grouping of both list views. Exported so tests
 * can pin that an inactive id cannot land above an active one.
 */
export function buildSavedOrder(
  activeIds: readonly string[],
  inactiveIds: readonly string[],
): string[] {
  return [...activeIds, ...inactiveIds];
}

export function MedicationOrderEditor({
  medications,
}: MedicationOrderEditorProps) {
  const { t, locale } = useTranslations();
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  // Per-section draft id order — null means "the order the host passed
  // in". Created on the first move so an untouched editor renders the
  // persisted order without churn; Cancel simply clears the drafts.
  const [draftActive, setDraftActive] = useState<string[] | null>(null);
  const [draftInactive, setDraftInactive] = useState<string[] | null>(null);

  const byId = new Map(medications.map((m) => [m.id, m]));
  const activeIds =
    draftActive ?? medications.filter((m) => m.active).map((m) => m.id);
  const inactiveIds =
    draftInactive ?? medications.filter((m) => !m.active).map((m) => m.id);

  async function save() {
    setSaving(true);
    const ok = await runSaveMedicationListOrder({
      order: buildSavedOrder(activeIds, inactiveIds),
      queryClient,
      t,
    });
    setSaving(false);
    if (ok) cancel();
  }

  function cancel() {
    setDraftActive(null);
    setDraftInactive(null);
  }

  // Presence of a draft implies dirty — no JSON comparison needed.
  const dirty = draftActive !== null || draftInactive !== null;

  /**
   * One group (Aktiv or Inaktiv) as its own list: a move cannot leave it,
   * so the saved order keeps the active block first by construction.
   */
  function section(
    heading: string,
    ids: string[],
    onChange: (ids: string[]) => void,
    slot: string,
  ) {
    return (
      <div className="space-y-2" data-slot={slot}>
        <p className="text-muted-foreground text-xs font-medium">{heading}</p>
        <ArrangeList
          disabled={saving}
          rowSlot="medication-reorder-row"
          handleSlot="medication-drag-handle"
          onReorder={(fromId, toId) =>
            onChange(
              reorderById(
                ids.map((id, order) => ({ id, order })),
                fromId,
                toId,
              ).map((r) => r.id),
            )
          }
          items={ids.flatMap((id) => {
            const med = byId.get(id);
            if (!med) return [];
            const dose = formatDose(med.dose, t, locale);
            return [
              {
                id,
                label: med.name,
                caption: med.active ? dose : `${dose}, ${t("common.inactive")}`,
              },
            ];
          })}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4" data-slot="medication-order-editor">
      {medications.length === 0 && (
        <EmptyState variant="plain" title={t("medications.emptyTitle")} />
      )}
      {activeIds.length > 0 &&
        section(
          t("common.active"),
          activeIds,
          setDraftActive,
          "medication-reorder-section-active",
        )}
      {inactiveIds.length > 0 &&
        section(
          t("common.inactive"),
          inactiveIds,
          setDraftInactive,
          "medication-reorder-section-inactive",
        )}
      <ArrangeActions
        dirty={dirty}
        saving={saving}
        onSave={() => void save()}
        onCancel={cancel}
      />
    </div>
  );
}
