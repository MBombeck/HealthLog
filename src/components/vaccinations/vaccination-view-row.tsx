"use client";

import { ChoiceRow } from "@/components/ui/choice-row";
import { useModuleListPrefs } from "@/lib/module-list-prefs";
import { useTranslations } from "@/lib/i18n/context";

/**
 * How the Impfpass lists its doses, a row of the page's wrench sheet and of
 * Settings > Arrangement: grouped
 * by vaccine or every dose by date. The choice is the account's (`groupBy` of
 * the `vaccinations` list layout), so it follows the person to every device.
 */
export function VaccinationViewRow() {
  const { t } = useTranslations();
  const { prefs, setGroupBy } = useModuleListPrefs("vaccinations");

  return (
    <ChoiceRow
      id="vaccination-view"
      label={t("moduleList.viewHeading")}
      value={prefs.groupBy}
      onChange={setGroupBy}
      options={[
        { value: "category", label: t("vaccinations.view.byVaccine") },
        { value: "none", label: t("vaccinations.view.byDate") },
      ]}
    />
  );
}
