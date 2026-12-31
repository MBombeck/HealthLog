"use client";

import { ModuleViewRow } from "@/components/settings/arrangement-cards";
import { ChoiceRow } from "@/components/ui/choice-row";
import {
  useCheckupRecommendations,
  useRecommendationChoices,
} from "@/hooks/use-checkup-recommendations";
import { useTranslations } from "@/lib/i18n/context";
import { useModuleListPrefs } from "@/lib/module-list-prefs";
import { RECOMMENDATION_COUNTRY_CHOICES } from "@/lib/settings/module-list-layout";

/**
 * How Check-ups lists its reminders, and whose recommendations it shows. The
 * same rows in the page's wrench sheet and under Settings > Arrangement.
 */
export function CheckupDisplayRows({ enabled = true }: { enabled?: boolean }) {
  const { t, locale } = useTranslations();
  const { prefs, setView } = useModuleListPrefs("vorsorge");
  const { data } = useCheckupRecommendations(enabled);
  const { setCountry } = useRecommendationChoices();
  const countries = new Intl.DisplayNames([locale], { type: "region" });

  return (
    <>
      <ModuleViewRow
        id="vorsorge-view-choice"
        view={prefs.view}
        onChange={setView}
      />
      {data ? (
        <ChoiceRow
          id="care-recommendation-country"
          label={t("checkups.recommendations.title")}
          value={data.country}
          onChange={(country) => void setCountry(country)}
          options={RECOMMENDATION_COUNTRY_CHOICES.map((choice) => ({
            value: choice,
            label:
              choice === "off"
                ? t("checkups.recommendations.off")
                : (countries.of(choice) ?? choice),
          }))}
        />
      ) : null}
    </>
  );
}
