"use client";

import { isMedicationActive } from "@/lib/medications/medication-active";
import { useQuery } from "@tanstack/react-query";

import {
  MedicationOrderEditor,
  type ReorderMedication,
} from "@/components/medications/medication-order-editor";
import { ChoiceRow } from "@/components/ui/choice-row";
import {
  ModuleOrderEditor,
  type ReorderItem,
} from "@/components/module-list/module-order-editor";
import {
  ArrangementChoicesCard,
  ArrangementOrderCard,
  GroupingRows,
} from "@/components/settings/arrangement-cards";
import { apiGet } from "@/lib/api/api-fetch";
import { useTranslations } from "@/lib/i18n/context";
import { applyMedicationOrder } from "@/lib/medications/medication-order";
import { queryKeys } from "@/lib/query-keys";
import { useMedicationListLayout } from "@/lib/queries/use-medication-list-layout";
import { sortMedicationCategoriesByDefault } from "@/lib/medication-list-layout";
import {
  applyCategoryOrder,
  mergeCategoryOrder,
} from "@/lib/settings/module-list-layout";
import { MEDICATION_CATEGORY_VALUES } from "@/lib/medications/category-values";
import { getMedicationCategoryLabel } from "@/lib/medications/category-label";
import { useMedicationCategories } from "@/components/medications/use-medication-categories";

/**
 * v1.16.10 — the "Medikamente" settings section. v1.18.0 promoted it
 * from a Layout-hub child to its own standalone nav entry and gathered the
 * medication-specific preferences here. v1.18.1 made medications a
 * toggleable fail-open module, so this nav entry hides when the account
 * turns the module off (the medication data routes stay live). Hosts:
 *   1. The list VIEW preference — cards vs table, written optimistically
 *      through the same `PUT /api/medications/layout` the page header
 *      toggle uses (the toggle component is shared).
 *   2. Grouping and default open preferences — the category grouping toggle
 *      and the open mode (expanded / flagged / collapsed), written optimistically.
 *   3. The manual ORDER editor — two grouped lists (Aktiv / Inaktiv)
 *      with drag + arrow reordering, flushed by an explicit Save,
 *      persisted as active-ids-then-inactive-ids on the same layout row.
 *
 * The medicine registry the leaflet search opens (#1430) is a choice rather
 * than an arrangement, so it lives on the medications page under Modules.
 * v1.44 — Arrangement holds order and view only; the injection-site
 * exclusions moved to the medications page under Modules.
 *
 * The list view + order both write through the same `/api/medications/layout`
 * contract the /medications page reads, so a save here repaints both views.
 */

/** The slice of the medications list the order editor needs. */
interface MedicationListEntry {
  id: string;
  name: string;
  dose: string;
  active: boolean;
  courseStatus?: "UPCOMING" | "CURRENT" | "ENDED";
}

export function MedicationsSection() {
  const { t } = useTranslations();
  const {
    layout,
    isLayoutLoading,
    setView,
    setGroupBy,
    setGroupsOpen,
    saveCategoryOrder,
  } = useMedicationListLayout();

  const { data: medications, isLoading } = useQuery({
    queryKey: queryKeys.medications(),
    queryFn: async () => {
      return apiGet<MedicationListEntry[]>("/api/medications");
    },
  });

  // Defensive against stale service-worker responses or any future API
  // shape change: only map when we actually have an array. The editor
  // receives the page's current effective order (active block first,
  // inactive after) so it opens showing exactly what both views render.
  const medsArray = Array.isArray(medications) ? medications : [];
  const ordered: ReorderMedication[] = [
    ...applyMedicationOrder(
      medsArray.filter((m) => isMedicationActive(m)),
      layout.order,
    ),
    ...applyMedicationOrder(
      medsArray.filter((m) => !isMedicationActive(m)),
      layout.order,
    ),
  ].map((m) => ({
    id: m.id,
    name: m.name,
    dose: m.dose,
    active: isMedicationActive(m),
  }));

  // v1.18.6 — the visible heading + subtitle now come from the shared
  // `<SettingsSectionFrame>` in the route; this body is the medication cards.
  return (
    <div className="space-y-4">
      {/* Each choice writes at once, so there is no Save button. */}
      <ArrangementChoicesCard id="medications-view" className="scroll-mt-28">
        <ChoiceRow
          id="medications-view-choice"
          label={t("moduleList.viewHeading")}
          value={layout.view}
          onChange={setView}
          options={[
            { value: "cards", label: t("moduleList.viewCards") },
            { value: "table", label: t("medications.viewTable") },
          ]}
        />
        <GroupingRows
          list="medications"
          groupBy={layout.groupBy ?? "none"}
          groupsOpen={layout.groupsOpen ?? "expanded"}
          onGroupBy={setGroupBy}
          onGroupsOpen={setGroupsOpen}
        />
      </ArrangementChoicesCard>

      {/* Category ordering for built-in and custom categories */}
      {(layout.groupBy ?? "none") === "category" ? (
        <MedicationsCategoryOrderCard
          savedCategoryOrder={layout.categoryOrder ?? []}
          onSave={saveCategoryOrder}
        />
      ) : null}

      {/* Manual order — applies to both list views. */}
      <ArrangementOrderCard
        id="medications-order"
        loading={isLoading || isLayoutLoading}
      >
        <MedicationOrderEditor medications={ordered} />
      </ArrangementOrderCard>
    </div>
  );
}

export function MedicationsCategoryOrderCard({
  savedCategoryOrder,
  onSave,
}: {
  savedCategoryOrder: readonly string[];
  onSave: (categoryOrder: string[]) => Promise<boolean>;
}) {
  const { t } = useTranslations();
  const customCategories = useMedicationCategories();

  // Built-in categories:
  // Default order follows Labs patterns: built-ins (excluding OTHER), then custom categories, then OTHER last.
  const builtInsWithoutOther = MEDICATION_CATEGORY_VALUES.filter(
    (c) => c !== "OTHER",
  ).map((c) => ({
    key: c,
    label: getMedicationCategoryLabel(c, t),
  }));

  const customItems = (customCategories.data ?? []).map((c) => ({
    key: c.key,
    label: c.label,
  }));

  const otherItem = {
    key: "OTHER",
    label: getMedicationCategoryLabel("OTHER", t),
  };

  const defaultCategories = sortMedicationCategoriesByDefault([
    ...builtInsWithoutOther,
    ...customItems,
    otherItem,
  ]);

  const orderedCategories = applyCategoryOrder(
    defaultCategories,
    savedCategoryOrder,
    "OTHER",
  );

  const reorderItems: ReorderItem[] = orderedCategories.map((c) => ({
    id: c.key,
    name: c.label,
  }));

  return (
    <ArrangementOrderCard
      id="medications-category-order"
      categoriesOf="medications"
      loading={customCategories.isLoading}
    >
      <div data-slot="medications-category-order-editor">
        <ModuleOrderEditor
          items={reorderItems}
          onSave={(order) =>
            onSave(mergeCategoryOrder(order, savedCategoryOrder))
          }
        />
      </div>
    </ArrangementOrderCard>
  );
}
