"use client";

/**
 * The amount of a card's next dose, said when a plan has an amount of its
 * own. It is the server's answer for that very dose (`nextDose`), never the
 * first plan's.
 */
import { useTranslations } from "@/lib/i18n/context";
import {
  countInText,
  slotDoseText,
  type SlotDose,
} from "@/lib/medications/slot-dose-text";
import { formatUnitsPerDose } from "@/lib/medications/units-per-dose";

/** Whether the chip with the medication's own dose would be wrong for it. */
export function isOtherAmount(slotDose: SlotDose): boolean {
  return slotDose.differs || slotDose.ambiguous;
}

/**
 * An amount other than the usual one, on a line of its own under the next
 * dose, due or not and on every width: the chip above names the usual one.
 */
export function OtherDoseAmount({
  slotDose,
}: {
  slotDose: SlotDose | null | undefined;
}) {
  const { t, locale } = useTranslations();
  if (!slotDose || !isOtherAmount(slotDose)) return null;
  return (
    <p
      className="text-dose-accent text-right text-sm font-medium"
      data-slot="medication-other-amount"
    >
      {slotDoseText(slotDose, t, locale)}
    </p>
  );
}

export function NextDoseAmount({
  slotDose,
  schedules,
}: {
  slotDose: SlotDose | null | undefined;
  schedules: ReadonlyArray<{
    dose?: string | null;
    unitsPerDose?: number | null;
  }>;
}) {
  const { t, locale } = useTranslations();
  if (!slotDose || isOtherAmount(slotDose)) return null;
  const amount = schedules.some((s) => s.dose)
    ? slotDoseText(slotDose, t, locale)
    : "";
  // A count already says the units ("2 tablets"), and one that disagrees with
  // them says nothing next to them.
  const units =
    !slotDose.unit &&
    !countInText(slotDose.dose) &&
    schedules.some((s) => s.unitsPerDose)
      ? slotDose.units
      : null;
  return (
    <>
      {amount && (
        <span className="text-dose-accent hidden font-medium sm:inline">
          , {amount}
        </span>
      )}
      {units !== null && (
        <span className="text-muted-foreground hidden sm:inline">
          ,{" "}
          {t("medications.perSlotUnits", {
            units: formatUnitsPerDose(units, locale),
          })}
        </span>
      )}
    </>
  );
}
