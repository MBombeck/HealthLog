"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";

import { SubPageShell } from "@/components/insights/sub-page-shell";
import { SourceProvenanceView } from "@/components/provenance/source-provenance-view";
import { BackLink } from "@/components/ui/back-link";
import { useTranslations } from "@/lib/i18n/context";
import {
  INSIGHTS_OVERVIEW,
  resolveValuesBackHref,
} from "@/lib/insights/values-back-link";
import { metricName } from "@/lib/measurements/type-label-keys";
import { isProvenanceType } from "@/lib/provenance/ranked-types";

/**
 * v1.44 — `/insights/sources` (#1204, #1108, #576).
 *
 * Where a metric's values come from: per day, every source that delivered
 * one and the one the source priority picked, with the reason; and two
 * sources side by side over a range. Reached from a metric's page and from
 * Settings > Source priority; `?type=` and `?date=` open it on a metric and a
 * day. Read-only: the order that decides the pick is edited in Settings.
 */
function SourcesPageBody() {
  const params = useSearchParams();
  const type = params.get("type");
  const date = params.get("date");
  return (
    <SourceProvenanceView
      initialType={type && isProvenanceType(type) ? type : null}
      initialDate={date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null}
    />
  );
}

/** Back to the metric page the link was on, or to the overview. */
function SourcesBackLink() {
  const { t } = useTranslations();
  const params = useSearchParams();
  const href = resolveValuesBackHref(params.get("from"));
  const type = params.get("type");
  return (
    <BackLink
      href={href}
      label={
        href !== INSIGHTS_OVERVIEW && type
          ? t("insights.subPage.valuesBackToMetric", {
              metric: metricName(type, t).full,
            })
          : t("insights.subPage.valuesBack")
      }
      dataSlot="metric-sources-back"
    />
  );
}

export default function InsightsSourcesPage() {
  const { t } = useTranslations();
  return (
    <SubPageShell
      title={t("sourceProvenance.title")}
      backLink={
        <Suspense fallback={null}>
          <SourcesBackLink />
        </Suspense>
      }
    >
      <Suspense fallback={null}>
        <SourcesPageBody />
      </Suspense>
    </SubPageShell>
  );
}
