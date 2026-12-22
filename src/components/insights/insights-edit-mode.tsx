"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";
import { LayoutGrid } from "lucide-react";

import { ArrangeActions } from "@/components/settings/_arrange-actions";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { ArrangeList, ArrangeSwitch } from "@/components/ui/arrange-list";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { reorderById } from "@/lib/insights-layout-reorder";
import {
  type InsightsLayout,
  type InsightsLayoutWithToken,
  type InsightsSectionConfig,
  type InsightsSectionId,
} from "@/lib/insights-layout";
import {
  arrangeSavePayload,
  arrangementSignature,
  reconcileArrangeDraft,
  seedArrangeDraft,
  sortByOrder,
} from "@/lib/insights-arrange-draft";
import { apiDelete, apiPut } from "@/lib/api/api-fetch";
import {
  readUpdatedAtToken,
  withBaseToken,
  isConflict,
} from "@/lib/api/optimistic-token";

/**
 * The Insights overview's arrangement, a card on Settings > Arrangement >
 * Insights: one row per overview section in an `ArrangeList` (grip, name,
 * a switch to show or hide it, arrows), and `ArrangeActions` below (Reset,
 * then Cancel and Save once there is a draft). Rows are lightweight, so the
 * sections' own data is never fetched here. Save PUTs the merged
 * `{ version: 2, sections, tiles }` blob; Reset DELETEs to the defaults.
 *
 * A save sends the CURRENT server tiles (never a copy taken at mount), so a
 * pill-order save made beside this card survives a later section save.
 */
/** Localized title key per section id — used for the edit-card label. */
const SECTION_TITLE_KEYS: Record<InsightsSectionId, string> = {
  "wellness-scores": "insights.derived.scores.sectionTitle",
  "daily-briefing": "insights.dailyBriefing.title",
  vitals: "insights.derived.vitals.sectionTitle",
  trends: "insights.trendsRow.title",
  "period-review": "insights.narrativeTitle",
  "cycle-summary": "cycle.insightsSummary.title",
  signals: "insights.derived.coincident.cardTitle",
  "rhythm-events": "insights.rhythmEvents.sectionTitle",
  "health-status": "insights.healthStatus.sectionTitle",
  breathing: "insights.breathingScreening.sectionTitle",
  "labs-changes": "insights.labsChanges.sectionTitle",
  ecg: "insights.ecg.sectionTitle",
};

interface InsightsEditModeProps {
  /** Resolved layout currently in effect (server copy, defaults while loading). */
  layout: InsightsLayout;
  /**
   * Which section ids are gated off right now (feature flag / data gate), so
   * the row renders dimmed with its switch disabled rather than offering a
   * toggle that does nothing.
   */
  gatedOffSectionIds: ReadonlySet<InsightsSectionId>;
}

export function InsightsEditMode({
  layout,
  gatedOffSectionIds,
}: InsightsEditModeProps) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();

  // Local section draft seeded from the resolved layout. Edits mutate the
  // draft only; "Fertig" flushes it via the PUT mutation. When the server copy
  // changes underneath (the pill manager beside the Settings card also flips
  // the "ecg" section), an untouched draft re-seeds in render — the
  // React-sanctioned "adjust state on prop change" pattern — so it never turns
  // someone else's save into a pending edit of its own.
  const [draftState, setDraftState] = useState(() =>
    seedArrangeDraft(layout.sections),
  );
  const reconciled = reconcileArrangeDraft(draftState, layout.sections);
  if (reconciled) setDraftState(reconciled);
  const draftSections = (reconciled ?? draftState).sections;
  const setDraftSections = (
    update: (sections: InsightsSectionConfig[]) => InsightsSectionConfig[],
  ) => setDraftState((d) => ({ ...d, sections: update(d.sections) }));

  const saveMutation = useMutation({
    mutationFn: async (sections: InsightsSectionConfig[]) => {
      // v1.32.21 — echo the optimistic-concurrency base token this edit
      // was based on so an interleaved write (a Settings pill-order Save, or
      // this surface open in another tab) 409s instead of clobbering.
      return apiPut<InsightsLayoutWithToken>(
        "/api/insights/layout",
        withBaseToken(
          arrangeSavePayload(sections, layout),
          readUpdatedAtToken(queryClient, queryKeys.insightsLayout()),
        ),
      );
    },
    onSuccess: (saved) => {
      // Optimistic-style settle: write the server-resolved layout (carrying
      // the advanced token) into the shared cache so the overview repaints in
      // the new order.
      queryClient.setQueryData(queryKeys.insightsLayout(), saved);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.insightsLayout(),
      });
      toast.success(t("insights.editMode.saveSuccess"));
    },
    onError: (err) => {
      // v1.32.21 — explicit-Save disposition: a 409 means someone else
      // committed since this edit was based. Refetch so the token advances,
      // KEEP the draft so the user can re-save, and nudge
      // gently — nothing was lost.
      if (isConflict(err)) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.insightsLayout(),
        });
        toast.message(t("common.conflictReloaded"));
        return;
      }
      showErrorToast(t("insights.editMode.saveError"), { cause: err });
    },
  });

  const resetMutation = useMutation({
    mutationFn: async () => {
      return apiDelete<InsightsLayout>("/api/insights/layout");
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKeys.insightsLayout(), saved);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.insightsLayout(),
      });
      // Re-seed the draft so the open editor reflects the restored defaults.
      setDraftState(seedArrangeDraft(saved.sections));
      toast.success(t("insights.editMode.resetSuccess"));
    },
    onError: (failure) =>
      showErrorToast(t("insights.editMode.saveError"), { cause: failure }),
  });

  const busy = saveMutation.isPending || resetMutation.isPending;
  const dirty =
    arrangementSignature(draftSections) !==
    arrangementSignature(layout.sections);

  function toggleSection(id: InsightsSectionId, visible: boolean) {
    setDraftSections((rows) =>
      rows.map((s) => (s.id === id ? { ...s, visible } : s)),
    );
  }

  function reorderSection(fromId: string, toId: string) {
    setDraftSections((rows) =>
      reorderById<InsightsSectionConfig>(rows, fromId, toId),
    );
  }

  const allHidden = draftSections.every((s) => !s.visible);

  return (
    <SettingsCard data-slot="insights-edit-mode">
      <SettingsCardHeader
        icon={LayoutGrid}
        title={t("insights.settings.overviewTitle")}
        titleId="insights-overview-arrange-title"
      />

      {allHidden && (
        <p
          className="text-muted-foreground text-sm"
          data-slot="insights-edit-all-hidden"
        >
          {t("insights.editMode.allHiddenHint")}
        </p>
      )}

      <ArrangeList
        disabled={busy}
        onReorder={reorderSection}
        rowSlot="insights-edit-section-row"
        handleSlot="insights-edit-section-handle"
        items={sortByOrder(draftSections).map((section) => {
          const title = t(SECTION_TITLE_KEYS[section.id]);
          const gatedOff = gatedOffSectionIds.has(section.id);
          return {
            id: section.id,
            label: title,
            // A gated section keeps its place and its switch, disabled, so
            // the row never jumps; the caption says why.
            caption: gatedOff ? t("insights.editMode.gatedHint") : undefined,
            dimmed: gatedOff,
            data: {
              "data-section": section.id,
              "data-gated": gatedOff ? "true" : undefined,
            },
            trailing: (
              <ArrangeSwitch
                ariaLabel={title}
                checked={section.visible}
                disabled={busy || gatedOff}
                slot="insights-edit-section-switch"
                onCheckedChange={(visible) =>
                  toggleSection(section.id, visible)
                }
              />
            ),
          };
        })}
      />

      <ArrangeActions
        dirty={dirty}
        saving={saveMutation.isPending}
        onSave={() => saveMutation.mutate(draftSections)}
        onCancel={() => setDraftState(seedArrangeDraft(layout.sections))}
        saveSlot="insights-edit-done"
        reset={{
          slot: "insights-edit-reset",
          label: t("insights.editMode.reset"),
          onReset: () => resetMutation.mutate(),
          pending: resetMutation.isPending,
          confirm: {
            title: t("insights.editMode.resetTitle"),
            body: t("insights.editMode.resetBody"),
            confirmLabel: t("insights.editMode.resetConfirm"),
          },
        }}
      />
    </SettingsCard>
  );
}
