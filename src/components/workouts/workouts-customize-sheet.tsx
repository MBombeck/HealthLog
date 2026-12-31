"use client";

import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { ListItem } from "@/components/ui/list-row";
import {
  PageCustomizeGroup,
  PageCustomizeRows,
  PageCustomizeSheet,
  type PageCustomizeLevel,
} from "@/components/ui/page-customize";
import { RowValue } from "@/components/ui/row-value";
import {
  ActivityGoalsForm,
  countActivityGoals,
} from "@/components/activity/activity-goals-form";
import { useActivityCalendar } from "@/hooks/use-activity-calendar";
import {
  holdsOwnerRights,
  useRecordCapabilities,
} from "@/hooks/use-record-capabilities";
import { useTranslations } from "@/lib/i18n/context";
import { MEASUREMENT_SOURCE_LIST_LABEL_KEYS } from "@/lib/i18n/source-labels";
import { translateOrNull } from "@/lib/i18n/translate-code";

import { typeWords } from "@/lib/measurements/type-words";
import { WorkoutsDisplayRows } from "./workouts-display-rows";

/**
 * "Seite anpassen" for the workouts page. Anzeige: the calendar on or off
 * and what it shows. Erfassung: the activity goals. Daten: where the
 * workouts come from, import and export.
 */
export function WorkoutsCustomizeSheet({
  open,
  onOpenChange,
  sources,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Source codes of the workouts, most frequent first (server-resolved). */
  sources: readonly string[];
}) {
  const { t } = useTranslations();
  const capabilities = useRecordCapabilities();
  const owner = holdsOwnerRights(capabilities);
  // The same cell the page's calendar reads: no second request.
  const calendar = useActivityCalendar("month", null, { enabled: open });
  const data = calendar.data;
  const [goalsOpen, setGoalsOpen] = useState(false);
  const goalsFormId = useId();

  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) setGoalsOpen(false);
  };

  const sourceNames = sources.map((code) => {
    const key =
      MEASUREMENT_SOURCE_LIST_LABEL_KEYS[
        code as keyof typeof MEASUREMENT_SOURCE_LIST_LABEL_KEYS
      ];
    return (key ? translateOrNull(t, key) : null) ?? typeWords(code);
  });
  const goalsSet = data ? countActivityGoals(data.goals) : 0;

  let levelView: PageCustomizeLevel | null = null;
  if (goalsOpen && data) {
    levelView = {
      title: t("pageCustomize.goals"),
      body: (
        <ActivityGoalsForm
          formId={goalsFormId}
          goals={data.goals}
          progress={data.goalProgress}
          onSaved={() => setGoalsOpen(false)}
        />
      ),
      footer: (
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => setGoalsOpen(false)}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="submit"
            form={goalsFormId}
            data-slot="activity-goals-save"
          >
            {t("common.save")}
          </Button>
        </>
      ),
    };
  }

  return (
    <PageCustomizeSheet
      open={open}
      onOpenChange={close}
      level={levelView}
      onBack={() => setGoalsOpen(false)}
    >
      <PageCustomizeGroup group="display">
        <PageCustomizeRows>
          <WorkoutsDisplayRows enabled={open} />
        </PageCustomizeRows>
      </PageCustomizeGroup>
      {owner && data ? (
        <PageCustomizeGroup group="capture">
          <ListItem
            data-slot="activity-calendar-set-goals"
            title={t("pageCustomize.goals")}
            onSelect={() => setGoalsOpen(true)}
            trailing={
              <RowValue chevron>
                {goalsSet > 0
                  ? t("pageCustomize.goalsSet", { count: goalsSet })
                  : null}
              </RowValue>
            }
          />
        </PageCustomizeGroup>
      ) : null}
      <PageCustomizeGroup group="data">
        <ListItem
          data-slot="workouts-customize-sources"
          title={t("pageCustomize.sources")}
          href="/settings/sources"
          trailing={
            <RowValue chevron title={sourceNames.join(", ")}>
              {sourceNames.join(", ")}
            </RowValue>
          }
        />
        {owner ? (
          <ListItem
            data-slot="workouts-customize-import"
            title={t("pageCustomize.import")}
            href="/settings/export"
            trailing={<RowValue chevron />}
          />
        ) : null}
        <ListItem
          data-slot="workouts-customize-export"
          title={t("pageCustomize.export")}
          href="/settings/export"
          trailing={<RowValue chevron />}
        />
      </PageCustomizeGroup>
    </PageCustomizeSheet>
  );
}
