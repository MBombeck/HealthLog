"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { ArrangeActions } from "@/components/settings/_arrange-actions";
import { ArrangeList, ArrangeSwitch } from "@/components/ui/arrange-list";
import { apiPut } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import {
  isConflict,
  readUpdatedAtToken,
  withBaseToken,
} from "@/lib/api/optimistic-token";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { moveId } from "@/lib/insights-layout-reorder";
import { contextSectionLabelKey } from "@/lib/mood/context-vocabulary";
import { MOOD_DIMENSIONS } from "@/lib/mood/dimensions";
import {
  resolveMoodEntryLayout,
  type EntryPart,
  type MoodEntryLayout,
  type MoodEntrySection,
} from "@/lib/mood/entry-layout";
import { queryKeys } from "@/lib/query-keys";
import {
  invalidateMoodTagCaches,
  updateManageCache,
  type ManageCatalog,
  type MoodTagLayoutResolved,
} from "./use-mood-tag-manage";

/** The names the entry form itself uses. */
const SECTION_LABEL_KEYS: Record<MoodEntrySection, string> = {
  stateOfMind: "mood.sectionLevelA",
  work: contextSectionLabelKey("work"),
  contacts: contextSectionLabelKey("contacts"),
  leisure: contextSectionLabelKey("leisure"),
  events: contextSectionLabelKey("events"),
  linkedDay: "mood.dayContext.linkedTitle",
  details: "mood.sectionNoteDetails",
};

function withVisibility<K extends string>(
  parts: readonly EntryPart<K>[],
  key: K,
  visible: boolean,
): EntryPart<K>[] {
  return parts.map((part) => (part.key === key ? { key, visible } : part));
}

/**
 * Which sections a mood entry shows, in which order, and which of the
 * state-of-mind sliders. Saved in the mood-tag layout, so the apps read the
 * same choice.
 */
export function EntrySectionsCard({ catalog }: { catalog: ManageCatalog }) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const saved = resolveMoodEntryLayout(catalog);
  const [draft, setDraft] = useState<MoodEntryLayout | null>(null);
  const shown = draft ?? saved;

  /** A draft moved back to what is saved is no draft. */
  function change(next: MoodEntryLayout) {
    setDraft(JSON.stringify(next) === JSON.stringify(saved) ? null : next);
  }

  const save = useMutation({
    mutationFn: (layout: MoodEntryLayout) =>
      apiPut<MoodTagLayoutResolved>(
        "/api/mood/tags/layout",
        withBaseToken(
          { ...layout },
          readUpdatedAtToken(queryClient, queryKeys.moodTagLayout()),
        ),
      ),
    onSuccess: (resolved) => {
      queryClient.setQueryData(queryKeys.moodTagLayout(), resolved);
      updateManageCache(queryClient, (current) => ({
        ...current,
        entrySections: resolved.entrySections,
        entrySliders: resolved.entrySliders,
      }));
      setDraft(null);
      toast.success(t("common.saved"));
    },
    onError: (err) => {
      if (isConflict(err)) {
        // The draft goes with the stale token: Save writes both lists whole, so
        // a kept draft would undo what the other device just saved.
        queryClient.removeQueries({ queryKey: queryKeys.moodTagLayout() });
        setDraft(null);
        toast.message(t("common.conflictReloaded"));
        return;
      }
      showErrorToast(localizedApiError(err, t, "common.error"), { cause: err });
    },
    onSettled: () => invalidateMoodTagCaches(queryClient),
  });
  const busy = save.isPending;

  const stateOfMindOn = shown.entrySections.some(
    (section) => section.key === "stateOfMind" && section.visible,
  );

  return (
    <div className="space-y-4" data-slot="mood-entry-sections-card">
      <ArrangeList
        disabled={busy}
        rowSlot="mood-entry-section-row"
        onReorder={(fromId, toId) => {
          const order = moveId(
            shown.entrySections.map((section) => section.key),
            fromId,
            toId,
          );
          change({
            ...shown,
            entrySections: order.flatMap((key) =>
              shown.entrySections.filter((section) => section.key === key),
            ),
          });
        }}
        items={shown.entrySections.map(({ key, visible }) => {
          const label = t(SECTION_LABEL_KEYS[key]);
          return {
            id: key,
            label,
            data: { "data-section": key },
            trailing: (
              <ArrangeSwitch
                ariaLabel={label}
                checked={visible}
                disabled={busy}
                onCheckedChange={(next) =>
                  change({
                    ...shown,
                    entrySections: withVisibility(
                      shown.entrySections,
                      key,
                      next,
                    ),
                  })
                }
              />
            ),
          };
        })}
      />
      {stateOfMindOn && (
        <div data-slot="mood-entry-sliders">
          <p className="text-muted-foreground px-1 py-1 text-xs font-semibold">
            {t("mood.sectionLevelA")}
          </p>
          {/* The sliders keep the order of the scales: switches only. */}
          <ArrangeList
            items={[]}
            onReorder={() => {}}
            rowSlot="mood-entry-slider-row"
            fixed={MOOD_DIMENSIONS.map(({ key, labelKey }) => ({
              id: key,
              label: t(labelKey),
              data: { "data-slider": key },
              trailing: (
                <ArrangeSwitch
                  ariaLabel={t(labelKey)}
                  checked={shown.entrySliders.some(
                    (slider) => slider.key === key && slider.visible,
                  )}
                  disabled={busy}
                  onCheckedChange={(next) =>
                    change({
                      ...shown,
                      entrySliders: withVisibility(
                        shown.entrySliders,
                        key,
                        next,
                      ),
                    })
                  }
                />
              ),
            }))}
          />
        </div>
      )}
      <ArrangeActions
        dirty={draft !== null}
        saving={busy}
        saveSlot="mood-entry-sections-save"
        onSave={() => save.mutate(shown)}
        onCancel={() => setDraft(null)}
      />
    </div>
  );
}
