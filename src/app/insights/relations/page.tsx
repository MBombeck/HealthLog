"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { Spline } from "lucide-react";

import { DiscoveredRelations } from "@/components/insights/discovered-relations";
import { SubPageShell } from "@/components/insights/sub-page-shell";
import { BackLink } from "@/components/ui/back-link";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { Skeleton } from "@/components/ui/skeleton";
import { useTranslations } from "@/lib/i18n/context";
import {
  INSIGHTS_OVERVIEW,
  resolveValuesBackHref,
} from "@/lib/insights/values-back-link";
import { useCorrelationDiscovery } from "@/lib/queries/use-correlation-discovery";

/** Back to the page the link was on, or to the overview. */
function RelationsBackLink() {
  const { t } = useTranslations();
  const href = resolveValuesBackHref(useSearchParams().get("from"));
  return (
    <BackLink
      href={href}
      label={
        href === INSIGHTS_OVERVIEW
          ? t("insights.subPage.valuesBack")
          : t("mentalHealth.back")
      }
      dataSlot="relations-back"
    />
  );
}

/**
 * Every relation the discovery scan found, the strongest first. The one
 * place that says how they are found and shows the figures behind each; the
 * page of a value lists its own and leads here.
 */
export default function InsightsRelationsPage() {
  const { t } = useTranslations();
  const { data, isError, error, refetch } = useCorrelationDiscovery();
  return (
    <SubPageShell
      title={t("insights.mood.discovery.subheading")}
      info={
        data
          ? t("insights.mood.discovery.footer", { tested: data.pairsTested })
          : undefined
      }
      backLink={
        <Suspense fallback={null}>
          <RelationsBackLink />
        </Suspense>
      }
    >
      {isError ? (
        <QueryErrorCard error={error} onRetry={() => void refetch()} />
      ) : !data ? (
        <Skeleton className="h-64 w-full rounded-xl" />
      ) : data.discovered.length === 0 ? (
        <EmptyState
          icon={<Spline className="size-6" />}
          title={t("insights.pattern.empty")}
        />
      ) : (
        <Card>
          <CardContent>
            <DiscoveredRelations pairs={data.discovered} statistics />
          </CardContent>
        </Card>
      )}
    </SubPageShell>
  );
}
