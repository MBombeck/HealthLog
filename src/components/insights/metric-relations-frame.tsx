"use client";

import { Spline } from "lucide-react";

import {
  DiscoveredRelations,
  RELATIONS_ON_A_CARD,
} from "@/components/insights/discovered-relations";
import { RelationsLink } from "@/components/insights/relations-link";
import { TileHeader } from "@/components/insights/tile-header";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { useTranslations } from "@/lib/i18n/context";
import type { DiscoveredCorrelation } from "@/lib/queries/use-correlation-discovery";

/** What `<MetricRelationsCard>` draws once it has a pair to show. */
export function MetricRelationsFrame({
  pairs,
}: {
  pairs: DiscoveredCorrelation[];
}) {
  const { t } = useTranslations();
  return (
    <Card data-slot="metric-relations">
      <CardHeader>
        <TileHeader
          icon={Spline}
          title={t("insights.mood.discovery.subheading")}
          right={<RelationsLink />}
        />
      </CardHeader>
      <CardContent>
        <DiscoveredRelations pairs={pairs} limit={RELATIONS_ON_A_CARD} />
      </CardContent>
    </Card>
  );
}
