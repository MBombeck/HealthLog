"use client";

import { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";

import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";
import { Skeleton } from "@/components/ui/skeleton";
import { ScorePage } from "@/components/insights/score-page/score-page";
import {
  DEVICE_RECOVERY_LABEL_KEYS,
  deviceSourceOf,
  useScoreRows,
} from "@/components/insights/recovery/device-score-rows";
import type { ScoreDetailId } from "@/lib/insights/score-detail/types";
import { metricHref } from "@/lib/links/hrefs";

/**
 * `/insights/scores/<metric>` — a score's own page, one page for every
 * HealthLog score (`ScorePage`, concept C): readiness, the sleep score, the
 * health score, stress and strain.
 *
 * `recovery` has no page of its own any more. The web drew the readiness
 * HealthLog stores each night as a second ring beside the live readiness,
 * the same blend under another name; a device's own recovery lives on
 * "Device scores". The slug therefore sends an account with a device's
 * recovery there and everyone else to readiness, so a saved link or a day
 * view tile never dead-ends. An unknown slug falls back to readiness.
 */

const SLUG_TO_METRIC: Record<string, ScoreDetailId> = {
  sleep: "SLEEP_SCORE",
  readiness: "READINESS",
  health: "HEALTH_SCORE",
  stress: "STRESS_SCORE",
  strain: "STRAIN_SCORE",
};

/** The page's one heading per score. */
const TITLE_KEYS: Record<ScoreDetailId, string> = {
  READINESS: "insights.derived.composite.READINESS.title",
  SLEEP_SCORE: "insights.derived.composite.SLEEP_SCORE.title",
  HEALTH_SCORE: "insights.healthScore.label",
  STRESS_SCORE: "insights.derived.scores.stress",
  STRAIN_SCORE: "insights.derived.scores.strain",
};

export default function CompositeScorePage() {
  const { t } = useTranslations();
  const params = useParams<{ metric: string }>();
  const slug = typeof params.metric === "string" ? params.metric : "";
  if (slug === "recovery") return <RecoveryRedirect />;
  const metric = SLUG_TO_METRIC[slug] ?? "READINESS";
  return (
    <ScorePage key={metric} metric={metric} title={t(TITLE_KEYS[metric])} />
  );
}

/** Sends the retired recovery slug where the account's recovery lives. */
function RecoveryRedirect() {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  const rows = useScoreRows("RECOVERY_SCORE", isAuthenticated);
  const settled = rows.isSuccess || rows.isError;
  const target =
    rows.isSuccess &&
    deviceSourceOf(rows.data, DEVICE_RECOVERY_LABEL_KEYS) !== null
      ? metricHref("recovery")
      : metricHref("readiness");

  useEffect(() => {
    if (settled && target) router.replace(target);
  }, [settled, target, router]);

  return (
    <div data-slot="recovery-score-redirect" className="space-y-3">
      <Skeleton className="h-[28rem] w-full rounded-xl" />
    </div>
  );
}
