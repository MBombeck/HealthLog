import { useState, type FormEvent } from "react";

import { GoalValueInput } from "@/components/targets/goal-value-input";
import { FieldGroup } from "@/components/ui/field-group";
import { NativeSelect } from "@/components/ui/native-select";
import {
  METRIC_BOUNDS,
  type ThresholdMetric,
} from "@/lib/analytics/effective-range";
import { resolveGlucoseUnit } from "@/lib/glucose";
import { useTranslations } from "@/lib/i18n/context";
import { resolveTargetUnitAdapter } from "@/lib/targets/target-unit-display";
import { ALL_METRICS } from "@/lib/validations/thresholds";

import { METRIC_LABEL_KEYS } from "../managed-record-settings-labels";
import {
  asRecord,
  FormFooter,
  formNumber,
  type SettingsFormProps,
} from "./form-kit";

export function ThresholdsSettingsForm({
  settings,
  disabled,
  onSave,
  saveLabel,
  error,
}: SettingsFormProps) {
  const { t } = useTranslations();
  const overrides = asRecord(settings.overrides);
  const effective = asRecord(settings.effective);
  const [metric, setMetric] = useState<ThresholdMetric>(ALL_METRICS[0]);
  const overrideRange = asRecord(overrides[metric]);
  const defaultRange = asRecord(asRecord(effective[metric]).range);
  const bounds = METRIC_BOUNDS[metric];
  // The managed record's goals are edited in the canonical unit (the form
  // has no unit preference of its own, and `bounds.unit` resolves glucose to
  // its stored mg/dL), so the adapter takes its identity path: no conversion, but the same step and rounding as the goals card
  // on the user's own record.
  const units = resolveTargetUnitAdapter(
    metric,
    bounds.unit,
    "metric",
    resolveGlucoseUnit(bounds.unit),
  );
  // Without an own goal and without a default (a child's record) the fields
  // start empty: the outer bounds are no suggestion.
  const seed = (own: unknown, fallback: unknown) =>
    typeof own === "number"
      ? own
      : typeof fallback === "number"
        ? fallback
        : null;
  const minimum = seed(overrideRange.min, defaultRange.greenMin);
  const maximum = seed(overrideRange.max, defaultRange.greenMax);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onSave({
      overrides: {
        [metric]: {
          min: formNumber(form, "minimum", minimum ?? bounds.min),
          max: formNumber(form, "maximum", maximum ?? bounds.max),
        },
      },
    });
  }

  return (
    <form className="grid gap-4 sm:grid-cols-3" onSubmit={submit}>
      <FieldGroup
        htmlFor="managed-threshold-metric"
        label={t("settings.sharedRecord.managedSettings.thresholds.metric")}
      >
        <NativeSelect
          onChange={(event) => setMetric(event.target.value as ThresholdMetric)}
          value={metric}
          disabled={disabled}
          id="managed-threshold-metric"
          name="metric"
        >
          {ALL_METRICS.map((entry) => (
            <option key={entry} value={entry}>
              {t(METRIC_LABEL_KEYS[entry])}
            </option>
          ))}
        </NativeSelect>
      </FieldGroup>
      <FieldGroup
        htmlFor="managed-threshold-minimum"
        label={t("settings.sharedRecord.managedSettings.thresholds.minimum")}
      >
        <GoalValueInput
          bounds={bounds}
          defaultValue={minimum === null ? "" : units.toDisplay(minimum)}
          disabled={disabled}
          id="managed-threshold-minimum"
          key={`${metric}-minimum`}
          name="minimum"
          required
          units={units}
        />
      </FieldGroup>
      <FieldGroup
        htmlFor="managed-threshold-maximum"
        label={t("settings.sharedRecord.managedSettings.thresholds.maximum")}
      >
        <GoalValueInput
          bounds={bounds}
          defaultValue={maximum === null ? "" : units.toDisplay(maximum)}
          disabled={disabled}
          id="managed-threshold-maximum"
          key={`${metric}-maximum`}
          name="maximum"
          required
          units={units}
        />
      </FieldGroup>
      <FormFooter
        disabled={disabled}
        label={saveLabel}
        error={error}
        span="sm:col-span-3"
      />
    </form>
  );
}
