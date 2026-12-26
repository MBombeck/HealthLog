"use client";

import type { Matcher } from "react-day-picker";

import { Calendar } from "@/components/ui/calendar";
import type { Locale } from "@/lib/i18n/config";
import { useTranslations } from "@/lib/i18n/context";

import { useWeekStart } from "@/hooks/use-week-start";
import { dayPickerWeekStart } from "@/lib/i18n/weekdays";
import { resolveDateFnsLocale } from "./calendar-locale";

/**
 * `DateField`'s single-day calendar, in its own module so the field can
 * load it on demand (`date-field.tsx`). Takes the app locale and resolves
 * the date-fns one here, beside react-day-picker, so neither rides the
 * field.
 */
export function DateFieldCalendar({
  appLocale,
  selected,
  onSelect,
  disabled,
  today,
  defaultMonth,
  span,
}: {
  appLocale: Locale;
  selected: Date | undefined;
  onSelect: (date: Date | undefined) => void;
  disabled: Matcher[] | undefined;
  /** The day the calendar marks as today, as a local date. */
  today: Date | undefined;
  defaultMonth: Date;
  /** The months a month and year select may jump between; none pages only. */
  span?: { startMonth: Date; endMonth: Date };
}) {
  const { t } = useTranslations();
  const firstDay = useWeekStart();
  return (
    <Calendar
      mode="single"
      selected={selected}
      onSelect={onSelect}
      disabled={disabled}
      today={today}
      defaultMonth={defaultMonth}
      locale={resolveDateFnsLocale(appLocale)}
      captionLayout={span ? "dropdown" : "label"}
      startMonth={span?.startMonth}
      endMonth={span?.endMonth}
      labels={{
        labelMonthDropdown: () => t("common.chooseMonth"),
        labelYearDropdown: () => t("common.chooseYear"),
      }}
      weekStartsOn={dayPickerWeekStart(firstDay)}
      autoFocus
    />
  );
}
