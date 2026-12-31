"use client";

import { TrendingUp } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryErrorRow } from "@/components/ui/query-error-row";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { TileHeader } from "@/components/insights/tile-header";
import {
  pairsOf,
  useCorrelationDiscovery,
} from "@/lib/queries/use-correlation-discovery";
import { useTranslations } from "@/lib/i18n/context";
import {
  MoodNarrativeFeed,
  type MoodNarrativeItem,
} from "./mood-narrative-feed";
import {
  DiscoveredRelations,
  RELATIONS_ON_A_CARD,
} from "../discovered-relations";
import { RelationsLink } from "../relations-link";
import { EmptyState } from "@/components/ui/empty-state";

/**
 * v1.12.7 — the single "What stands out" card.
 *
 * The mood page used to carry TWO separate "what stands out" surfaces: the
 * narrative takeaway feed up top, and the FDR-controlled discovered relations
 * lower down — both titled "What stands out", both taking a full card. This
 * folds them into ONE card: one `TileHeader`, the narrative one-liners, then
 * the discovered day-to-day relations as a labelled subsection. Each half
 * gates independently — the card renders whatever has content and degrades to
 * nothing when both are empty, so it never paints an empty shell.
 *
 * The discovered-relations fetch lives here (the correlation-discovery surface
 * is optional and self-degrades on a 403); the narrative items arrive from the
 * mood-insights aggregate the parent already holds.
 */
export function MoodWhatStandsOut({
  narratives,
}: {
  narratives: MoodNarrativeItem[];
}) {
  const { t } = useTranslations();

  const { data, isLoading, isError, error, refetch } =
    useCorrelationDiscovery();

  const moodPairs = !data ? [] : pairsOf(data.discovered, ["MOOD"]);
  const hasNarratives = narratives.length > 0;
  const hasDiscovered = moodPairs.length > 0;

  if (!hasNarratives && !isLoading && !isError && !data) return null;

  return (
    <Card data-slot="mood-what-stands-out">
      <CardHeader>
        <TileHeader
          icon={TrendingUp}
          title={t("insights.mood.narrative.title")}
        />
      </CardHeader>
      <CardContent className="space-y-4">
        {hasNarratives && <MoodNarrativeFeed items={narratives} />}
        {isLoading ? (
          <Skeleton
            data-slot="mood-discovery-loading"
            className="h-16 w-full"
          />
        ) : null}
        {isError ? (
          <QueryErrorRow
            inset
            error={error}
            slot="mood-discovery-error"
            onRetry={() => void refetch()}
          />
        ) : null}
        {!isLoading && !isError && data && !hasDiscovered ? (
          <EmptyState
            variant="plain"
            title={t("insights.pattern.empty")}
            data-slot="mood-discovery-empty"
          />
        ) : null}
        {hasDiscovered && (
          <div className="space-y-1">
            <div className="flex items-baseline justify-between gap-2 text-sm font-medium">
              <span>{t("insights.mood.discovery.subheading")}</span>
              <RelationsLink />
            </div>
            <DiscoveredRelations
              pairs={moodPairs}
              limit={RELATIONS_ON_A_CARD}
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
}
