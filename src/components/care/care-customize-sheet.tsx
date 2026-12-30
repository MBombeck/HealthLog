"use client";

import { useState } from "react";

import { useContextLinks } from "@/components/layout/context-links";
import { CheckupOrderEditor } from "@/components/measurement-reminders/vorsorge-settings";
import { InlineAction } from "@/components/ui/inline-action";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import {
  PageCustomizeGroup,
  PageCustomizeSheet,
  type PageCustomizeLevel,
} from "@/components/ui/page-customize";
import { RowValue, RowValueSelect } from "@/components/ui/row-value";
import {
  useCheckupRecommendations,
  useRecommendationChoices,
} from "@/hooks/use-checkup-recommendations";
import { recommendationName } from "@/lib/checkups/recommendation-text";
import { RECOMMENDATION_COUNTRIES } from "@/lib/checkups/recommendation-rules";
import { useTranslations } from "@/lib/i18n/context";
import { useModuleListPrefs } from "@/lib/module-list-prefs";
import type { RecommendationCountryChoice } from "@/lib/settings/module-list-layout";

type Level = "order" | "hidden" | null;

const REMINDER_SURFACE = "settings:notifications#vorsorge-reminders";

/**
 * "Customize page" for Check-ups. Display: the view and the order of the
 * reminders, whose recommendations are listed, and the put-away ones.
 * Reminders: their switches. Data: the care calendar.
 */
export function CareCustomizeSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, locale } = useTranslations();
  const { prefs, setView } = useModuleListPrefs("vorsorge");
  const { data } = useCheckupRecommendations(open);
  const { setCountry, setHidden } = useRecommendationChoices();
  const links = useContextLinks("/care");
  const [level, setLevel] = useState<Level>(null);
  const hidden = data?.hidden ?? [];

  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) setLevel(null);
  };

  let levelView: PageCustomizeLevel | null = null;
  if (level === "order") {
    levelView = {
      title: t("moduleList.reorder.heading"),
      body: <CheckupOrderEditor />,
    };
  } else if (level === "hidden" && hidden.length > 0) {
    levelView = {
      title: t("checkups.recommendations.hidden"),
      body: (
        <ListGroup data-slot="care-customize-hidden-list">
          {hidden.map((item) => (
            <ListItem
              key={item.id}
              data-recommendation={item.id}
              title={recommendationName(item, t)}
              trailing={
                <InlineAction
                  size="sm"
                  className="font-normal"
                  onClick={() => void setHidden(item.id, false)}
                >
                  {t("checkups.recommendations.restore")}
                </InlineAction>
              }
            />
          ))}
        </ListGroup>
      ),
    };
  }

  const countries = new Intl.DisplayNames([locale], { type: "region" });
  const viewLabel = t("moduleList.viewHeading");
  const countryLabel = t("checkups.recommendations.title");
  const row = (link: (typeof links)[number]) => (
    <ListItem
      key={link.surface}
      data-surface={link.surface}
      title={t(link.labelKey)}
      href={link.href}
    />
  );
  const reminders = links.filter((link) => link.surface === REMINDER_SURFACE);
  const feeds = links.filter((link) => link.surface !== REMINDER_SURFACE);

  return (
    <PageCustomizeSheet
      open={open}
      onOpenChange={close}
      level={levelView}
      onBack={() => setLevel(null)}
    >
      <PageCustomizeGroup group="display">
        <ListItem
          title={viewLabel}
          trailing={
            <RowValueSelect
              aria-label={viewLabel}
              data-testid="care-view"
              value={prefs.view}
              onChange={(e) => setView(e.target.value as typeof prefs.view)}
            >
              <option value="cards">{t("moduleList.viewCards")}</option>
              <option value="list">{t("moduleList.viewList")}</option>
            </RowValueSelect>
          }
        />
        <ListItem
          title={t("moduleList.reorder.heading")}
          data-slot="care-customize-order"
          onSelect={() => setLevel("order")}
          trailing={<RowValue chevron />}
        />
        {data ? (
          <ListItem
            title={countryLabel}
            trailing={
              <RowValueSelect
                aria-label={countryLabel}
                data-testid="care-recommendation-country"
                value={data.country}
                onChange={(e) =>
                  void setCountry(e.target.value as RecommendationCountryChoice)
                }
              >
                {RECOMMENDATION_COUNTRIES.map((country) => (
                  <option key={country} value={country}>
                    {countries.of(country)}
                  </option>
                ))}
                <option value="off">{t("checkups.recommendations.off")}</option>
              </RowValueSelect>
            }
          />
        ) : null}
        {hidden.length > 0 ? (
          <ListItem
            title={t("checkups.recommendations.hidden")}
            data-slot="care-customize-hidden"
            onSelect={() => setLevel("hidden")}
            trailing={<RowValue chevron />}
          />
        ) : null}
      </PageCustomizeGroup>
      {reminders.length > 0 ? (
        <PageCustomizeGroup group="reminders">
          {reminders.map(row)}
        </PageCustomizeGroup>
      ) : null}
      {feeds.length > 0 ? (
        <PageCustomizeGroup group="data">{feeds.map(row)}</PageCustomizeGroup>
      ) : null}
    </PageCustomizeSheet>
  );
}
