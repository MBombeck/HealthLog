import { labUnitDisplay, withLabUnit } from "@/lib/labs/dimensionless";
import type { LabNumberFormat } from "@/lib/labs/format-value";
import { cn } from "@/lib/utils";

/** What stands where the unit of a number would, when nobody named it. */
export function LabUnitMissing({
  t,
  className,
}: {
  t: (key: string) => string;
  className?: string;
}) {
  return (
    <span
      data-slot="lab-unit-missing"
      className={cn("text-muted-foreground font-normal", className)}
    >
      {t("labs.unit.missing")}
    </span>
  );
}

/**
 * One lab reading as a person reads it: the text result, or the number with
 * its unit. Where the marker has a unit and the number was stored without one
 * (`unitMissing`), that stands in the unit's place. No hooks, so the share
 * page renders it on the server too.
 */
export function LabReadingValue({
  reading,
  formatNumber,
  t,
  unitClassName,
}: {
  reading: {
    value: number | null;
    valueText: string | null;
    unit: string;
    sourceValue?: number | null;
    unitMissing?: boolean;
  };
  formatNumber: LabNumberFormat;
  t: (key: string) => string;
  unitClassName?: string;
}) {
  const shown =
    reading.value === null
      ? (reading.valueText ?? "")
      : formatNumber(reading.value, reading.sourceValue);
  if (reading.unitMissing) {
    return (
      <>
        {shown} <LabUnitMissing t={t} className={unitClassName} />
      </>
    );
  }
  if (reading.value === null) return <>{shown}</>;
  if (!unitClassName || !labUnitDisplay(reading.unit)) {
    return <>{withLabUnit(shown, reading.unit)}</>;
  }
  return (
    <>
      {shown}{" "}
      <span className={unitClassName}>{labUnitDisplay(reading.unit)}</span>
    </>
  );
}
