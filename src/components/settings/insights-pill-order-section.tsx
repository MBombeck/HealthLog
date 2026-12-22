"use client";

import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";
import { ListOrdered, Loader2 } from "lucide-react";

import { ArrangeActions } from "@/components/settings/_arrange-actions";
import { ArrangeList, ArrangeSwitch } from "@/components/ui/arrange-list";
import { useTranslations } from "@/lib/i18n/context";
import { useAuth } from "@/hooks/use-auth";
import { queryKeys } from "@/lib/query-keys";
import { useInsightsLayoutQuery } from "@/hooks/use-insights-layout";
import {
  reorderById,
  rebuildTilesWithReorderedVitals,
} from "@/lib/insights-layout-reorder";
import {
  type InsightsLayoutWithToken,
  type InsightsTileConfig,
} from "@/lib/insights-layout";
import {
  MANAGER_GROUP_ORDER,
  SUB_PAGE_MANAGER_GROUP_SLUGS,
  type ManagerGroup,
} from "@/lib/insights/sub-page-metric";
import { SUB_PAGE_TABS } from "@/lib/insights/sub-page-tabs";
import { apiPut } from "@/lib/api/api-fetch";
import {
  readUpdatedAtToken,
  withBaseToken,
  isConflict,
} from "@/lib/api/optimistic-token";
import { EmptyState } from "@/components/ui/empty-state";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";

/**
 * v1.15.18 — dedicated pill-sort control for the Insights settings section.
 * v1.15.20 — pill VISIBILITY joins the same list: each row carries the eye
 * toggle the overview edit cards use, flipping `tiles[].visible` (the field
 * that already gates both the top-nav pill and the overview Vitals grid since
 * v1.15.14). Sorting and show/hide for the detail pages live on ONE surface;
 * the on-page edit mode's former "Manage detail pages" disclosure retired in
 * favour of a link here.
 *
 * The Insights nav PILLS persist to `insightsLayoutJson.tiles[].order`, a field
 * that is ALREADY separate from the overview `sections[].order` in layout v2.
 * Until v1.15.18 the pill order could only be changed implicitly through the
 * overview "Anpassen" → "Kacheln verwalten" disclosure (the Vitals row), which
 * the maintainer found unintuitive. This is the explicit surface: drag the
 * pills, toggle their eyes, "Speichern" PUTs the merged `{ tiles }` blob to
 * `/api/insights/layout`, which the tab strip + overview share via
 * `queryKeys.insightsLayout()`.
 *
 * Each manager group is its own `ArrangeList`, so a move never crosses a
 * group boundary; the actions are `ArrangeActions` (Cancel and Save once
 * there is a draft).
 */

const MANAGER_GROUP_HEADER_KEYS: Record<ManagerGroup, string> = {
  vitals: "insights.tabStrip.vitalsParent.label",
  body: "insights.tabStrip.bodyParent.label",
  activity: "insights.tabStrip.activityParent.label",
  sleep: "insights.editMode.groupSleep",
  heart: "insights.tabStrip.heartParent.label",
  hearing: "insights.tabStrip.hearingParent.label",
  environment: "insights.tabStrip.environmentParent.label",
  metabolic: "insights.tabStrip.metabolicParent.label",
  mood: "insights.editMode.groupMood",
  events: "insights.editMode.groupEvents",
};

/**
 * Stable fingerprint used to detect when the server copy changed. Carries
 * both the id order AND each tile's visibility so a save that only flipped
 * an eye still re-seeds the draft baseline.
 */
function layoutSignature(tiles: readonly InsightsTileConfig[]): string {
  return [...tiles]
    .sort((a, b) => a.order - b.order)
    .map((tile) => `${tile.id}:${tile.visible ? 1 : 0}`)
    .join(",");
}

export function InsightsPillOrderSection({ id }: { id?: string }) {
  const { t } = useTranslations();
  const { isAuthenticated } = useAuth();
  const queryClient = useQueryClient();
  const { layout, isLoading, isSuccess } =
    useInsightsLayoutQuery(isAuthenticated);

  // Local draft of the tiles, seeded from the resolved layout and re-seeded in
  // render (the React-sanctioned "adjust state on prop change" pattern, no
  // effect) whenever the server copy's id-order changes — e.g. after a save or
  // once the GET settles. Tracking the last-seeded signature in STATE (not a
  // ref) keeps the reseed render-safe and idempotent while leaving in-flight
  // drag edits untouched: the baseline only advances when the *server* order
  // differs from what we last seeded from.
  // v1.30 — ECG has no `MeasurementType` and therefore no
  // sub-page tile; its overview presence is the `"ecg"` SECTION. Surface it
  // here as a Heart-group row so hiding the ECG surface is reversible from the
  // same place the user manages every other Heart detail page. The eye toggles
  // the `"ecg"` section's `visible` flag (the exact flag a user flips in the
  // overview "Anpassen" editor). The tab-strip ECG pill stays a permanent,
  // data-gated route back and is deliberately NOT gated on this flag, so
  // hiding the overview card can never orphan a user's recordings again.
  const serverEcgVisible =
    layout.sections.find((s) => s.id === "ecg")?.visible ?? true;
  // Fold the ECG section flag into the re-seed fingerprint so a server-side
  // change to it (e.g. saved from the overview arrange editor) re-seeds the
  // ECG draft too, not just tile edits.
  const serverSignature = `${layoutSignature(layout.tiles)}|ecg:${
    serverEcgVisible ? 1 : 0
  }`;
  const [seededSignature, setSeededSignature] = useState(serverSignature);
  const [draftTiles, setDraftTiles] = useState<InsightsTileConfig[]>(() =>
    [...layout.tiles].sort((a, b) => a.order - b.order),
  );
  const [ecgVisibleDraft, setEcgVisibleDraft] = useState(serverEcgVisible);
  if (isSuccess && serverSignature !== seededSignature) {
    setSeededSignature(serverSignature);
    setDraftTiles([...layout.tiles].sort((a, b) => a.order - b.order));
    setEcgVisibleDraft(serverEcgVisible);
  }

  const saveMutation = useMutation({
    mutationFn: async (tiles: InsightsTileConfig[]) => {
      // Preserve the overview section order/visibility verbatim — this surface
      // owns the PILL order. The ONE exception is the `"ecg"` section, whose
      // eye lives in this manager; override it only when the user actually
      // flipped it so an unchanged save stays a section no-op.
      const sections =
        ecgVisibleDraft !== serverEcgVisible
          ? layout.sections.map((s) =>
              s.id === "ecg" ? { ...s, visible: ecgVisibleDraft } : s,
            )
          : layout.sections;
      // v1.32.21 — echo the base token so a concurrent insights write
      // (the overview edit mode, or another tab) 409s instead of clobbering.
      return apiPut<InsightsLayoutWithToken>(
        "/api/insights/layout",
        withBaseToken(
          { version: 2, sections, tiles },
          readUpdatedAtToken(queryClient, queryKeys.insightsLayout()),
        ),
      );
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKeys.insightsLayout(), saved);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.insightsLayout(),
      });
      toast.success(t("insights.pillOrder.saveSuccess"));
    },
    onError: (err) => {
      // v1.32.21 — explicit-Save disposition: on a 409 refetch so the
      // token advances, KEEP the draft so the user can re-save, nudge gently.
      if (isConflict(err)) {
        void queryClient.invalidateQueries({
          queryKey: queryKeys.insightsLayout(),
        });
        toast.message(t("common.conflictReloaded"));
        return;
      }
      showErrorToast(t("insights.pillOrder.saveError"), { cause: err });
    },
  });

  const busy = saveMutation.isPending;

  // Group the draft tiles the same way the tab strip + manager do, so each
  // group's pills sort within their own `SortableContext`.
  const tilesByGroup = useMemo(() => {
    const byId = new Map<string, InsightsTileConfig>(
      draftTiles.map((tile) => [tile.id, tile]),
    );
    return MANAGER_GROUP_ORDER.map((group) => {
      const rows = SUB_PAGE_MANAGER_GROUP_SLUGS[group]
        .map((slug) => {
          const cfg = byId.get(slug);
          return {
            id: slug as string,
            labelKey: SUB_PAGE_TABS[slug].labelKey,
            visible: cfg?.visible ?? false,
            order: cfg?.order ?? Number.MAX_SAFE_INTEGER,
          };
        })
        .sort((a, b) => a.order - b.order);
      return { group, rows };
    }).filter((g) => g.rows.length > 0);
  }, [draftTiles]);

  function reorderInGroup(group: ManagerGroup, fromId: string, toId: string) {
    const groupRows = tilesByGroup.find((g) => g.group === group)?.rows ?? [];
    const groupMemberIds = new Set(groupRows.map((r) => r.id));
    const subset = groupRows.map((r) => ({ id: r.id, order: r.order }));
    const reorderedIds = reorderById(subset, fromId, toId).map((r) => r.id);

    // Substitute this group's slots in their new relative order through the
    // tested, total-order helper, leaving every other tile's relative order
    // untouched.
    setDraftTiles((tiles) =>
      rebuildTilesWithReorderedVitals(tiles, reorderedIds, (id) =>
        groupMemberIds.has(id),
      ),
    );
  }

  /**
   * Flip one tile's visibility in the draft. Persisted on "Speichern" through
   * the same `{ tiles }` PUT as the order — `tiles[].visible` is the field the
   * tab strip and the overview Vitals grid already read (v1.15.14).
   */
  function toggleTileVisible(id: string, visible: boolean) {
    setDraftTiles((tiles) =>
      tiles.map((tile) => (tile.id === id ? { ...tile, visible } : tile)),
    );
  }

  const dirty = useMemo(
    () =>
      layoutSignature(layout.tiles) !== layoutSignature(draftTiles) ||
      ecgVisibleDraft !== serverEcgVisible,
    [layout.tiles, draftTiles, ecgVisibleDraft, serverEcgVisible],
  );

  return (
    <SettingsCard
      as="section"
      id={id}
      data-slot="insights-pill-order-section"
      aria-labelledby="insights-pill-order-title"
    >
      <SettingsCardHeader
        icon={ListOrdered}
        titleId="insights-pill-order-title"
        title={t("insights.pillOrder.title")}
        description={t("insights.pillOrder.detail")}
      />

      {isLoading ? (
        <p
          className="text-muted-foreground text-sm"
          data-slot="insights-pill-order-loading"
        >
          <Loader2 className="mr-2 inline h-3.5 w-3.5 animate-spin align-text-bottom motion-reduce:animate-none" />
        </p>
      ) : tilesByGroup.length === 0 ? (
        <EmptyState
          variant="plain"
          data-slot="insights-pill-order-empty"
          title={t("insights.pillOrder.empty")}
        />
      ) : (
        <div className="-mx-4 max-h-[60vh] space-y-3 overflow-y-auto overscroll-contain px-4 md:-mx-6 md:px-6">
          {tilesByGroup.map(({ group, rows }) => (
            <div
              key={group}
              data-slot="insights-pill-order-group"
              data-group={group}
            >
              <p className="text-muted-foreground px-1 py-1 text-xs font-semibold">
                {t(MANAGER_GROUP_HEADER_KEYS[group])}
              </p>
              <ArrangeList
                disabled={busy}
                onReorder={(fromId, toId) =>
                  reorderInGroup(group, fromId, toId)
                }
                rowSlot="insights-pill-order-row"
                handleSlot="insights-pill-order-handle"
                items={rows.map((tile) => {
                  const title = t(tile.labelKey);
                  return {
                    id: tile.id,
                    label: title,
                    data: { "data-tile": tile.id },
                    trailing: (
                      <ArrangeSwitch
                        ariaLabel={title}
                        checked={tile.visible}
                        disabled={busy}
                        slot="insights-pill-order-switch"
                        onCheckedChange={(visible) =>
                          toggleTileVisible(tile.id, visible)
                        }
                      />
                    ),
                  };
                })}
                // ECG rides the Heart group as a row without grip or
                // arrows: it has no `MeasurementType` and no tile order. Its
                // switch flips the `"ecg"` overview section.
                fixed={
                  group === "heart"
                    ? [
                        {
                          id: "ecg",
                          label: t("insights.navEcg"),
                          data: { "data-tile": "ecg" },
                          trailing: (
                            <ArrangeSwitch
                              ariaLabel={t("insights.navEcg")}
                              checked={ecgVisibleDraft}
                              disabled={busy}
                              slot="insights-pill-order-switch"
                              onCheckedChange={setEcgVisibleDraft}
                            />
                          ),
                        },
                      ]
                    : undefined
                }
              />
            </div>
          ))}
        </div>
      )}
      <ArrangeActions
        dirty={dirty}
        saving={busy}
        onSave={() => saveMutation.mutate(draftTiles)}
        onCancel={() => {
          setDraftTiles([...layout.tiles].sort((a, b) => a.order - b.order));
          setEcgVisibleDraft(serverEcgVisible);
        }}
        saveSlot="insights-pill-order-save"
      />
    </SettingsCard>
  );
}
