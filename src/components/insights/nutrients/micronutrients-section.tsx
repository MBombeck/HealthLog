"use client";

import { Leaf } from "lucide-react";

import { ListGroup, ListItem } from "@/components/ui/list-row";
import { RowValue } from "@/components/ui/row-value";
import { SectionHeading } from "@/components/ui/section-heading";
import { useTranslations } from "@/lib/i18n/context";
import { nutrientHref } from "@/lib/links/hrefs";
import {
  NUTRIENT_CATALOG,
  isNutrientCode,
  type NutrientCode,
  type NutrientGroup,
} from "@/lib/nutrients/catalog";

import { useNutrientAmount, useNutrientSummaryLabel } from "./nutrient-series";
import type { NutrientOverviewRow, NutrientPeriodSummaryDto } from "./types";

/**
 * The groups the list shows, in order, each under its own label. Omega-3
 * appears only when a supplement's composition logged it.
 */
const MICRONUTRIENT_GROUPS: ReadonlyArray<NutrientGroup> = [
  "vitamin",
  "mineral",
  "omega3",
];

type ListedRow = NutrientOverviewRow & {
  nutrient: NutrientCode;
  summary: NutrientPeriodSummaryDto & { mean: number };
};

function isListed(row: NutrientOverviewRow): row is ListedRow {
  return (
    isNutrientCode(row.nutrient) &&
    MICRONUTRIENT_GROUPS.includes(NUTRIENT_CATALOG[row.nutrient].group) &&
    row.summary !== undefined &&
    row.summary.loggedDays > 0 &&
    row.summary.mean !== null
  );
}

/**
 * Vitamins and minerals over the page's range: the mean per logged day on
 * the right, its one label beneath, each row leading to the nutrient's page.
 * Only codes logged in the range; nothing at all without one.
 */
export function MicronutrientsSection({
  rows,
  range,
}: {
  rows: ReadonlyArray<NutrientOverviewRow>;
  range: number;
}) {
  const { t } = useTranslations();
  const amount = useNutrientAmount();
  const labelOf = useNutrientSummaryLabel();
  const listed = rows.filter(isListed);
  if (listed.length === 0) return null;
  return (
    <section className="space-y-3" data-slot="nutrients-micronutrients">
      <SectionHeading icon={Leaf} title={t("nutrients.micronutrients.title")} />
      {MICRONUTRIENT_GROUPS.map((group) => {
        const groupRows = listed.filter(
          (row) => NUTRIENT_CATALOG[row.nutrient].group === group,
        );
        if (groupRows.length === 0) return null;
        const labelId = `nutrients-group-${group}`;
        return (
          <div
            key={group}
            className="space-y-1.5"
            data-slot="nutrients-micronutrient-group"
          >
            <h3
              id={labelId}
              className="text-muted-foreground text-xs font-medium"
            >
              {t(`nutrients.micronutrients.groups.${group}`)}
            </h3>
            <ListGroup aria-labelledby={labelId}>
              {groupRows.map((row) => (
                <ListItem
                  key={row.nutrient}
                  data-code={row.nutrient}
                  data-slot="nutrients-micronutrient-row"
                  href={nutrientHref(row.nutrient, range)}
                  title={t(`nutrients.names.${row.nutrient}`)}
                  meta={labelOf(
                    row.nutrient,
                    row.summary,
                    row.effectiveTarget ?? null,
                  )}
                  trailing={
                    <RowValue chevron className="tabular-nums">
                      {amount(row.nutrient, row.summary.mean)}
                    </RowValue>
                  }
                />
              ))}
            </ListGroup>
          </div>
        );
      })}
    </section>
  );
}
