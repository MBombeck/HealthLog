"use client";

/**
 * Settings > Arrangement > Illness: the card-vs-list view and the manual
 * order of the episodes, persisted per account through
 * `useModuleListPrefs("illness")`.
 */
import {
  ArrangementChoicesCard,
  ArrangementOrderCard,
  ModuleViewRow,
} from "@/components/settings/arrangement-cards";
import { useTranslations, useFormatters } from "@/lib/i18n/context";
import {
  ModuleOrderEditor,
  type ReorderItem,
} from "@/components/module-list/module-order-editor";
import { applyOrder, useModuleListPrefs } from "@/lib/module-list-prefs";
import { useIllnessEpisodes } from "./use-illness";

export function IllnessSettings() {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const { data: episodes, isLoading } = useIllnessEpisodes(true);
  const { prefs, setView, setOrder } = useModuleListPrefs("illness");

  const ordered = applyOrder(episodes ?? [], prefs.order, (e) => e.id);
  const reorderItems: ReorderItem[] = ordered.map((e) => ({
    id: e.id,
    name: e.label,
    secondary: [
      t(`illness.type.${e.type}`),
      e.resolvedAt
        ? t("illness.status.recovered")
        : e.lifecycle === "CHRONIC_ONGOING"
          ? t("illness.status.ongoing")
          : t("illness.status.active"),
      fmt.dateShortSmart(new Date(e.onsetAt)),
    ].join(", "),
  }));

  return (
    <div className="space-y-4">
      <ArrangementChoicesCard id="illness-view" className="scroll-mt-28">
        <ModuleViewRow
          id="illness-view-choice"
          view={prefs.view}
          onChange={setView}
        />
      </ArrangementChoicesCard>
      <ArrangementOrderCard id="illness-order" loading={isLoading}>
        <ModuleOrderEditor items={reorderItems} onSave={setOrder} />
      </ArrangementOrderCard>
    </div>
  );
}
