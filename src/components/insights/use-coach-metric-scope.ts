"use client";

import { useEffect } from "react";

import { metricScopeFromExplainer } from "@/components/insights/coach-metric-scope";
import { useCoachLaunch } from "@/lib/insights/coach-launch-context";
import { useTranslations } from "@/lib/i18n/context";

/**
 * Register a page's metric as the Coach launch context's page context while
 * the page is mounted, so the global FAB opens a conversation narrowed to it
 * with a data-aware seed question. A metric with no Coach source leaves the
 * FAB on its default target; `undefined` registers nothing. The cleanup
 * lifts the context on navigation away. Shared by `SubPageShell` and the
 * domain pages Insights hosts (workouts).
 */
export function useCoachMetricScope(metric: string | undefined): void {
  const { t } = useTranslations();
  const registerContext = useCoachLaunch()?.registerContext;
  useEffect(() => {
    if (!metric || !registerContext) return;
    const resolved = metricScopeFromExplainer(metric);
    if (!resolved) return;
    return registerContext({
      scope: {
        metric: resolved.metric,
        also: resolved.also,
        window: resolved.window,
      },
      // The question is an i18n key, resolved so the composer seed reads in
      // the user's language.
      prefill: t(resolved.question),
    });
  }, [metric, registerContext, t]);
}

/**
 * Register the one workout a page shows, so the global FAB opens a fresh
 * conversation scoped to it, the same scope `/coach?c=new&workout=<id>`
 * seeds. `undefined` registers nothing.
 */
export function useCoachWorkoutContext(workoutId: string | undefined): void {
  const registerContext = useCoachLaunch()?.registerContext;
  useEffect(() => {
    if (!workoutId || !registerContext) return;
    return registerContext({ workoutId });
  }, [workoutId, registerContext]);
}
