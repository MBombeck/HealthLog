"use client";

import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { RowValueSelect } from "@/components/ui/row-value";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { localizedApiError } from "@/lib/api/localized-error";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { useBpHomeWeekMutations } from "@/lib/queries/use-bp-home-week";
import type { BpHomeWeekStart } from "@/lib/validations/bp-home-week";

const DEFAULTS: BpHomeWeekStart = {
  startDay: "today",
  morningHour: 7,
  eveningHour: 20,
  reminders: true,
};

/** Kept beside the schema's own bounds (`bpHomeWeekStartSchema`). */
const MORNING_HOURS = [4, 5, 6, 7, 8, 9, 10, 11];
const EVENING_HOURS = [18, 19, 20, 21, 22, 23];

/**
 * Starting the guided blood pressure week: when, and whether the server
 * reminds, at which two hours. The week itself is fixed, so there is nothing
 * else to choose.
 */
export function BpHomeWeekSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const { start } = useBpHomeWeekMutations();
  const [draft, setDraft] = useState(DEFAULTS);
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const patch = (part: Partial<BpHomeWeekStart>) =>
    setDraft((prev) => ({ ...prev, ...part }));

  const submit = async () => {
    setError(null);
    try {
      await start.mutateAsync(draft);
      onOpenChange(false);
    } catch (err) {
      setError(localizedApiError(err, t, "common.error"));
    }
  };

  const hourRow = (
    key: "morningHour" | "eveningHour",
    label: string,
    hours: readonly number[],
  ) => (
    <SettingRow
      label={label}
      labelFor={`${ids}-${key}`}
      trailing={
        <RowValueSelect
          id={`${ids}-${key}`}
          data-field={key}
          value={draft[key]}
          onChange={(e) => patch({ [key]: Number(e.target.value) })}
        >
          {hours.map((h) => (
            <option key={h} value={h}>
              {fmt.wallTime(`${String(h).padStart(2, "0")}:00`)}
            </option>
          ))}
        </RowValueSelect>
      }
    />
  );

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("insights.bpHomeWeek.title")}
      contentWidth="md"
      footer={
        <Button
          type="button"
          data-slot="bp-home-week-start"
          disabled={start.isPending}
          onClick={() => void submit()}
        >
          {t("daily.action.start")}
        </Button>
      }
    >
      <div
        className="space-y-4"
        data-slot="bp-home-week-sheet"
        data-surface="sheet"
      >
        <p className="text-sm">{t("insights.bpHomeWeek.prepare")}</p>
        <SettingRows>
          <SettingRow
            label={t("treatmentSeries.form.startsOn")}
            labelFor={`${ids}-start`}
            trailing={
              <RowValueSelect
                id={`${ids}-start`}
                data-field="startDay"
                value={draft.startDay}
                onChange={(e) =>
                  patch({
                    startDay: e.target.value as BpHomeWeekStart["startDay"],
                  })
                }
              >
                <option value="today">{t("day.today")}</option>
                <option value="tomorrow">{t("medications.tomorrow")}</option>
              </RowValueSelect>
            }
          />
          <SwitchRow
            label={t("pageCustomize.group.reminders")}
            checked={draft.reminders}
            onCheckedChange={(reminders) => patch({ reminders })}
          />
          {draft.reminders ? (
            <>
              {hourRow(
                "morningHour",
                t("insights.bpTimeOfDay.part.morning"),
                MORNING_HOURS,
              )}
              {hourRow(
                "eveningHour",
                t("insights.bpTimeOfDay.part.evening"),
                EVENING_HOURS,
              )}
            </>
          ) : null}
        </SettingRows>
        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}
      </div>
    </ResponsiveSheet>
  );
}
