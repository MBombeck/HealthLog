"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTranslations } from "@/lib/i18n/context";
import { isDimensionlessUnit } from "@/lib/labs/dimensionless";

import { LabUnitInput } from "./lab-unit-input";

/**
 * The value of the reading being edited: a text result, or a number. A number
 * stored without its unit (`unitNotStated`) also asks for that unit, empty:
 * the marker's would be a guess, which is why the reading has none.
 */
export function LabValueEditField({
  text,
  value,
  onChange,
  unit,
  onUnitChange,
  markerUnit,
}: {
  text: boolean;
  value: string;
  onChange: (value: string) => void;
  /** Null when the reading has its unit. */
  unit: string | null;
  onUnitChange: (unit: string) => void;
  markerUnit: string | undefined;
}) {
  const { t } = useTranslations();
  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor="lab-edit-value">
          {text ? t("labs.form.qualitativeResult") : t("labs.form.value")}
        </Label>
        <Input
          id="lab-edit-value"
          inputMode={text ? undefined : "decimal"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          maxLength={text ? 120 : undefined}
          required
        />
      </div>
      {unit !== null ? (
        <div className="space-y-1.5">
          <Label htmlFor="lab-edit-unit">{t("labs.units.unitLabel")}</Label>
          <LabUnitInput
            id="lab-edit-unit"
            value={unit}
            onChange={onUnitChange}
            maxLength={40}
            required
            allowNoUnit={isDimensionlessUnit(markerUnit)}
          />
        </div>
      ) : null}
    </>
  );
}
