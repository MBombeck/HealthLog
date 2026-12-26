import { type ReactNode } from "react";

import { useTranslations } from "@/lib/i18n/context";
import { cardLowStockRunwayDays } from "@/lib/medications/supply-runway";

type SupplyFacts = Omit<
  Parameters<typeof cardLowStockRunwayDays>[0],
  "thresholds"
> & {
  /** Server-resolved: fewer doses left than the person's own minimum. */
  belowMinimumStock?: boolean;
};

/**
 * The low-stock line of a medication card, or null while the supply is fine.
 * The days it still covers, once they are at or under the reorder-lead-aware
 * trigger the daily reminder uses; else the doses left while they are fewer
 * than the minimum the person set (#2248), which stands until refilled.
 */
export function useSupplyNotice(
  medication: SupplyFacts,
  thresholds: Parameters<typeof cardLowStockRunwayDays>[0]["thresholds"],
): string | null {
  const { t } = useTranslations();
  const days = cardLowStockRunwayDays({ ...medication, thresholds });
  if (days !== null) return t("medications.cardLowStockRunway", { days });
  return medication.belowMinimumStock && medication.stockDosesRemaining != null
    ? t("medications.cardLowStockDoses", {
        doses: medication.stockDosesRemaining,
      })
    : null;
}

export function SupplyNotice({ children }: { children: ReactNode }) {
  return (
    <span
      className="text-warning ml-auto font-medium"
      data-slot="medication-card-low-stock"
    >
      {children}
    </span>
  );
}
