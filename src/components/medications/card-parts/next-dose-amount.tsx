"use client";

/**
 * The amount on a card's next-dose line, said when a plan has an amount of its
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
import { cn } from "@/lib/utils";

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
  if (!slotDose) return null;
  const amount =
    slotDose.differs || schedules.some((s) => s.dose)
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
        <span
          className={cn(
            "text-dose-accent font-medium",
            // A phone has the usual dose in the chip above. Any other amount
            // has to stand here, or the chip is read as this dose's.
            !slotDose.differs && !slotDose.ambiguous && "hidden sm:inline",
          )}
        >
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
