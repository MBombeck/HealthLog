"use client";

import { ChoiceRow } from "@/components/ui/choice-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { availableMeasures } from "@/components/activity/activity-calendar-card";
import { useActivityCalendar } from "@/hooks/use-activity-calendar";
import { useTranslations } from "@/lib/i18n/context";
import { useModuleListPrefs } from "@/lib/module-list-prefs";

/**
 * What the workouts page shows above its list: the calendar on or off, and
 * what it counts. The same rows in the page's wrench sheet and under
 * Settings > Arrangement.
 */
export function WorkoutsDisplayRows({ enabled = true }: { enabled?: boolean }) {
  const { t } = useTranslations();
  const { prefs, setSummary, setSummaryMeasure } =
    useModuleListPrefs("workouts");
  // The same cell the page's calendar reads: no second request.
  const data = useActivityCalendar("month", null, { enabled }).data;
  const measures = availableMeasures(data);

  return (
    <>
      <SwitchRow
        data-slot="workouts-customize-calendar"
        label={t("insights.workouts.customize.calendar")}
        checked={prefs.summary}
        onCheckedChange={setSummary}
      />
      {prefs.summary && data?.measure && measures.length > 1 ? (
        <ChoiceRow
          id="workouts-calendar-measure"
          label={t("insights.workouts.customize.calendarShows")}
          value={data.measure}
          onChange={setSummaryMeasure}
          options={measures.map((measure) => ({
            value: measure,
            label: t(`activityCalendar.metric.${measure}`),
          }))}
        />
      ) : null}
    </>
  );
}
