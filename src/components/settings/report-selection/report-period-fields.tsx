"use client";

/**
 * The period controls of the export panel: the select with the preset lengths
 * and, for a custom period, its two dates. Both read and write the one
 * `ReportPeriod` the request is built from.
 */
import { DateField } from "@/components/ui/date-field";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useTranslations } from "@/lib/i18n/context";
import {
  customPeriod,
  earliestStart,
  lastDaysPeriod,
  PRESET_RANGES,
  type ReportPeriod,
} from "@/lib/report-selection/report-period";

interface PeriodFieldProps {
  period: ReportPeriod;
  onChange: (period: ReportPeriod) => void;
  today: string;
}

export function ReportPeriodSelect({
  period,
  onChange,
  today,
}: PeriodFieldProps) {
  const { t } = useTranslations();
  return (
    <>
      <Label htmlFor="hr-range">{t("settings.healthRecord.range")}</Label>
      <NativeSelect
        id="hr-range"
        value={period.kind === "custom" ? "custom" : String(period.days)}
        onChange={(e) =>
          onChange(
            e.target.value !== "custom"
              ? { kind: "preset", days: Number(e.target.value) }
              : period.kind === "preset"
                ? lastDaysPeriod(period.days, today)
                : period,
          )
        }
      >
        {PRESET_RANGES.map((preset) => (
          <option key={preset} value={String(preset)}>
            {t(`settings.healthRecord.range${preset}`)}
          </option>
        ))}
        <option value="custom">{t("settings.healthRecord.rangeCustom")}</option>
      </NativeSelect>
    </>
  );
}

/** The two dates, only while the period is a custom one. */
export function ReportPeriodDates({
  period,
  onChange,
  today,
}: PeriodFieldProps) {
  const { t } = useTranslations();
  if (period.kind !== "custom") return null;
  const { from, to } = period;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor="hr-range-start">
          {t("settings.healthRecord.rangeCustomStart")}
        </Label>
        <DateField
          id="hr-range-start"
          value={from}
          onChange={(next) => onChange(customPeriod(next, to, today))}
          min={earliestStart(to || today)}
          max={to || today}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="hr-range-end">
          {t("settings.healthRecord.rangeCustomEnd")}
        </Label>
        <DateField
          id="hr-range-end"
          value={to}
          onChange={(next) => onChange(customPeriod(from, next, today))}
          min={from || undefined}
          max={today}
        />
      </div>
    </div>
  );
}
