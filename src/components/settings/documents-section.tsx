"use client";

import {
  ArrangementChoicesCard,
  ModuleViewRow,
} from "@/components/settings/arrangement-cards";
import { ChoiceRow } from "@/components/ui/choice-row";
import { useTranslations } from "@/lib/i18n/context";
import { useDocumentsLayout } from "@/lib/queries/use-documents-layout";

/**
 * Settings > Arrangement > Documents, reached from the wrench in the vault:
 * cards or the list, and how the months follow each other. Both persist per
 * person through `/api/documents/inbound/layout`.
 */
export function DocumentsSection() {
  const { t } = useTranslations();
  const { layout, setView, setArrangement } = useDocumentsLayout();

  return (
    <ArrangementChoicesCard data-slot="documents-layout-settings">
      <ModuleViewRow
        id="documents-view"
        view={layout.view}
        onChange={setView}
      />
      <ChoiceRow
        id="documents-arrangement"
        label={t("documents.layout.arrangementHeading")}
        value={layout.arrangement}
        onChange={setArrangement}
        options={[
          { value: "stacked", label: t("documents.layout.stacked") },
          { value: "flow", label: t("documents.layout.flow") },
        ]}
      />
    </ArrangementChoicesCard>
  );
}
