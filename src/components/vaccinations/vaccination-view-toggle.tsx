"use client";

import { CalendarDays, Syringe } from "lucide-react";

import { Segmented } from "@/components/ui/segmented";
import { useTranslations } from "@/lib/i18n/context";
import { useModuleListPrefs } from "@/lib/module-list-prefs";

/**
 * The Impfpass view switch in the page header: doses grouped by vaccine or
 * every dose by date. Icon-only, like the card/list toggle of the other module
 * lists, so it fits beside the title and the add button on a phone. The
 * choice is the account's (`groupBy` of the `vaccinations` list layout), so it
 * follows the person to every device.
 */
export function VaccinationViewToggle() {
  const { t } = useTranslations();
  const { prefs, setGroupBy } = useModuleListPrefs("vaccinations");

  return (
    <Segmented
      mode="toggle"
      iconOnly
      value={prefs.groupBy}
      onChange={setGroupBy}
      label={t("moduleList.viewToggleLabel")}
      slot="vaccination-view"
      options={[
        {
          value: "category",
          label: t("vaccinations.view.byVaccine"),
          icon: Syringe,
        },
        {
          value: "none",
          label: t("vaccinations.view.byDate"),
          icon: CalendarDays,
        },
      ]}
    />
  );
}
