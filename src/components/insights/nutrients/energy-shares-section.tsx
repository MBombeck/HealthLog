"use client";

import { Percent } from "lucide-react";

import { ListGroup, ListItem } from "@/components/ui/list-row";
import { RowValue } from "@/components/ui/row-value";
import { SectionHeading } from "@/components/ui/section-heading";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { formatNutrientAmount } from "@/lib/nutrients/format-amount";
import { ENERGY_SHARE_RANGES } from "@/lib/nutrients/period-summary";

import type { NutrientEnergySharesDto } from "./types";

/**
 * The energy shares of the macronutrients over the page's range, as rows:
 * the share on the right, the EFSA range beneath (protein per kilogram of
 * the latest weight instead). Alcohol appears only when some was logged.
 * Every number is the server's (`energyShares` on `GET /api/nutrients`).
 */
export function EnergySharesSection({
  shares,
}: {
  shares: NutrientEnergySharesDto | null | undefined;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  if (!shares) return null;
  const range = (r: { min: number; max: number }) =>
    t("nutrients.shares.range", { min: r.min, max: r.max });
  const rows: Array<{ key: string; meta?: string; value: number }> = [
    {
      key: "carbohydrates",
      meta: range(ENERGY_SHARE_RANGES.carbohydrates),
      value: shares.carbohydrates,
    },
    { key: "fat", meta: range(ENERGY_SHARE_RANGES.fat), value: shares.fat },
    {
      key: "protein",
      meta:
        shares.proteinPerKg === null
          ? undefined
          : t("nutrients.shares.perKg", {
              value: formatNutrientAmount(fmt, shares.proteinPerKg),
            }),
      value: shares.protein,
    },
  ];
  if (shares.alcohol !== null) {
    rows.push({ key: "alcohol", value: shares.alcohol });
  }
  return (
    <section className="space-y-3" data-slot="nutrients-energy-shares">
      <SectionHeading icon={Percent} title={t("nutrients.shares.title")} />
      <ListGroup>
        {rows.map((row) => (
          <ListItem
            key={row.key}
            data-part={row.key}
            title={t(`nutrients.names.${row.key}`)}
            meta={row.meta}
            trailing={
              <RowValue className="tabular-nums">
                {t("nutrients.shares.percent", { value: row.value })}
              </RowValue>
            }
          />
        ))}
      </ListGroup>
    </section>
  );
}
