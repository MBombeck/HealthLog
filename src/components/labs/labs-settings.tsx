"use client";

/**
 * The Labs module's settings, in two places since v1.44:
 *
 * `LabsSettings` — Settings > Arrangement > Labs: the card-vs-list view
 * (MOD-03), the sort (recency, alphabetical or manual, MOD-04) and the manual
 * order of the biomarkers, and whether the list shows its categories, which
 * of them start open and their order. Persisted per account through
 * `useModuleListPrefs("labs")`.
 *
 * `LabsModuleSettings` — Settings > Modules > Labs: the on-device text
 * recognition opt-in and the biomarker catalog (`BiomarkerManager`). The two
 * pages link to each other.
 */
import { useQuery } from "@tanstack/react-query";
import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { FlaskConical, ScanText } from "lucide-react";

import {
  ArrangementChoicesCard,
  ArrangementOrderCard,
  GroupingRows,
  ModuleViewRow,
} from "@/components/settings/arrangement-cards";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { ChoiceRow } from "@/components/ui/choice-row";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { Switch } from "@/components/ui/switch";
import { apiGet } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import {
  ModuleOrderEditor,
  type ReorderItem,
} from "@/components/module-list/module-order-editor";
import {
  applyOrder,
  useModuleListPrefs,
  type ModuleSortDir,
} from "@/lib/module-list-prefs";
import { mergeCategoryOrder } from "@/lib/settings/module-list-layout";

import { BiomarkerManager } from "./biomarker-manager";
import type {
  BiomarkerDto,
  BiomarkerListResponse,
  LabOverviewResponse,
} from "./types";
import { useLabsLocalOcr, useUpdateLabsLocalOcr } from "./use-ocr-extract";
import { labUnitLabel } from "@/lib/labs/dimensionless";

export function LabsSettings() {
  const { t } = useTranslations();
  const {
    prefs,
    setView,
    setOrder,
    setSortDir,
    setGroupBy,
    setGroupsOpen,
    setCategoryOrder,
  } = useModuleListPrefs("labs");

  const { data, isLoading } = useQuery({
    queryKey: queryKeys.biomarkers(),
    queryFn: () => apiGet<BiomarkerListResponse>("/api/biomarkers"),
  });
  const markers: BiomarkerDto[] = data?.biomarkers ?? [];

  const ordered = applyOrder(markers, prefs.order, (m) => m.id);
  const reorderItems: ReorderItem[] = ordered.map((m) => ({
    id: m.id,
    name: m.name,
    secondary: [labUnitLabel(m.unit, t), m.panel].filter(Boolean).join(", "),
  }));

  const manual = prefs.sortDir === "manual";

  return (
    <div className="space-y-4">
      <ArrangementChoicesCard id="labs-view" className="scroll-mt-28">
        <ModuleViewRow
          id="labs-view-choice"
          view={prefs.view}
          onChange={setView}
        />
        <ChoiceRow<ModuleSortDir>
          id="labs-sort"
          label={t("labs.sort.heading")}
          value={prefs.sortDir}
          onChange={setSortDir}
          options={[
            { value: "recentDesc", label: t("labs.sort.recentDesc") },
            { value: "recentAsc", label: t("labs.sort.recentAsc") },
            { value: "alphaAsc", label: t("labs.sort.alphaAsc") },
            { value: "alphaDesc", label: t("labs.sort.alphaDesc") },
            { value: "manual", label: t("labs.sort.manual") },
          ]}
        />
        <GroupingRows
          list="labs"
          groupBy={prefs.groupBy}
          groupsOpen={prefs.groupsOpen}
          onGroupBy={setGroupBy}
          onGroupsOpen={setGroupsOpen}
        />
      </ArrangementChoicesCard>

      {prefs.groupBy === "category" ? (
        <LabsCategoryOrderCard
          onSave={(shown) =>
            setCategoryOrder(mergeCategoryOrder(shown, prefs.categoryOrder))
          }
        />
      ) : null}

      {manual ? (
        <ArrangementOrderCard id="labs-order" loading={isLoading}>
          <ModuleOrderEditor items={reorderItems} onSave={setOrder} />
        </ArrangementOrderCard>
      ) : null}
    </div>
  );
}

/**
 * The order of the categories. The server answers them already in the
 * person's order (`GET /api/labs/overview` applies `categoryOrder`), so the
 * editor lists them as given, under the labels the overview carries, and
 * sends the whole order on Save.
 */
function LabsCategoryOrderCard({
  onSave,
}: {
  onSave: (categoryOrder: string[]) => Promise<boolean>;
}) {
  const { locale } = useTranslations();
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: queryKeys.labResultsOverview(locale),
    queryFn: () => apiGet<LabOverviewResponse>("/api/labs/overview"),
  });
  const items: ReorderItem[] = (data?.categories ?? []).map((category) => ({
    id: category.key,
    name: category.label,
  }));

  return (
    <ArrangementOrderCard
      id="labs-category-order"
      categoriesOf="labs"
      loading={isLoading}
      error={isError ? error : undefined}
      onRetry={() => void refetch()}
    >
      <ModuleOrderEditor items={items} onSave={onSave} />
    </ArrangementOrderCard>
  );
}

export function LabsModuleSettings() {
  const { t } = useTranslations();
  // v1.18.10 — local (in-browser) OCR opt-in. Lets a user whose AI provider
  // can't read images still scan a report: the image is OCR'd on-device and
  // only the extracted text is sent to the text-only provider.
  const localOcr = useLabsLocalOcr();
  const updateLocalOcr = useUpdateLabsLocalOcr();

  return (
    <div className="space-y-4">
      {/* v1.18.10 — local (in-browser) OCR opt-in for lab scans. */}
      <SettingsCard id="labs-local-ocr" className="scroll-mt-28">
        <SettingsCardHeader
          icon={ScanText}
          title={t("labs.localOcr.heading")}
          description={t("labs.localOcr.description")}
          status={
            localOcr.data ? (
              <Switch
                checked={localOcr.data.labsLocalOcrEnabled}
                disabled={updateLocalOcr.isPending}
                onCheckedChange={(checked) =>
                  updateLocalOcr.mutate(checked, {
                    onSuccess: () =>
                      toastWrittenOutcome("success", t("common.saved")),
                    onError: (failure) =>
                      showErrorToast(t("settings.savingError"), {
                        cause: failure,
                      }),
                  })
                }
                aria-label={t("labs.localOcr.heading")}
              />
            ) : null
          }
        />
        {localOcr.isError ? (
          <QueryErrorRow
            inset
            error={localOcr.error}
            onRetry={() => void localOcr.refetch()}
          />
        ) : null}
      </SettingsCard>

      {/* Biomarker catalog — define / edit / delete. */}
      <SettingsCard id="labs-biomarkers" className="scroll-mt-28">
        <SettingsCardHeader
          icon={FlaskConical}
          title={t("labs.biomarker.manageTitle")}
        />
        <BiomarkerManager />
      </SettingsCard>
    </div>
  );
}
