"use client";

import { ListItem } from "@/components/ui/list-row";
import { RowValueSelect } from "@/components/ui/row-value";
import { useModuleListPrefs } from "@/lib/module-list-prefs";
import { useTranslations } from "@/lib/i18n/context";

/**
 * How the Impfpass lists its doses, a row of the page's wrench sheet: grouped
 * by vaccine or every dose by date. The choice is the account's (`groupBy` of
 * the `vaccinations` list layout), so it follows the person to every device.
 */
export function VaccinationViewRow() {
  const { t } = useTranslations();
  const { prefs, setGroupBy } = useModuleListPrefs("vaccinations");
  const label = t("moduleList.viewHeading");

  return (
    <ListItem
      title={label}
      trailing={
        <RowValueSelect
          aria-label={label}
          data-testid="vaccination-view"
          value={prefs.groupBy}
          onChange={(e) => setGroupBy(e.target.value as typeof prefs.groupBy)}
        >
          <option value="category">{t("vaccinations.view.byVaccine")}</option>
          <option value="none">{t("vaccinations.view.byDate")}</option>
        </RowValueSelect>
      }
    />
  );
}
