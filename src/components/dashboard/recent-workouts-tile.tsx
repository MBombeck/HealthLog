"use client";

import { RecordLink } from "@/components/layout/record-link";
import { useOpenHref } from "@/hooks/use-open-href";
import Link from "next/link";
import { Activity } from "lucide-react";

import { formatDurationMinutes } from "@/lib/i18n/duration";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { useWorkouts, type WorkoutListEntry } from "@/hooks/use-workouts";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { TileHeader } from "@/components/insights/tile-header";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { iconForSport } from "@/lib/workouts/sport-icons";
import { translateOrNull } from "@/lib/i18n/translate-code";

/**
 * v1.4.32 — `<RecentWorkoutsTile>`.
 *
 * Dashboard card that surfaces the user's three most-recent workouts,
 * one row each, with the sport icon + the day + the duration. The
 * tile is gated on the `recentWorkouts` widget id in
 * `DEFAULT_DASHBOARD_LAYOUT` — operators / users opt out via Settings
 * → Dashboard. Without a workout the card does not render.
 *
 * Cache: shares the `["workouts", "recent", { limit: 3 }]` slot with
 * the canonical `useWorkouts({ limit: 3 })` consumer so navigating
 * between the dashboard and `/insights/workouts` is a single
 * round-trip per session.
 */

function renderRow(workout: WorkoutListEntry, sportName: string) {
  const Icon = iconForSport(workout.sportType);
  return (
    <span
      data-slot="recent-workouts-row"
      className="flex items-center gap-3 text-sm"
    >
      <span
        aria-hidden="true"
        className="bg-muted text-muted-foreground flex size-7 shrink-0 items-center justify-center rounded-full"
      >
        <Icon className="size-3.5" />
      </span>
      <span className="min-w-0 flex-1 truncate font-medium">{sportName}</span>
    </span>
  );
}

export function RecentWorkoutsTile() {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const { data, isError, error, refetch } = useWorkouts({ limit: 3 });

  // A query's `isLoading` is not a hydration-safe branch: TanStack reports the
  // optimistic mount fetch on the client's very first render and cannot on the
  // server, so an `isLoading` gate renders one thing in the streamed HTML and
  // another in the hydration render — React #418, and the whole streamed
  // dashboard is discarded. Gate on what both sides can see instead: whether
  // the cell holds an answer yet.
  const showLoading = !data && !isError;
  const allHref = useOpenHref()("/insights/workouts");
  const workouts = data?.workouts ?? [];

  // No workout: no card (`src/lib/data/shown.ts`).
  if (data && !isError && workouts.length === 0) return null;

  return (
    <Card data-slot="recent-workouts-tile" className="h-full">
      <CardHeader>
        {/* Canonical tile header (foreground icon + title) — the same
            `TileHeader` contract the Insights tiles use, so the dashboard
            stops speaking a separate header language. `size="sm"` matches the
            compact dashboard tile. */}
        <TileHeader
          icon={Activity}
          size="sm"
          title={t("dashboard.recentWorkouts.title")}
          titleAs="h2"
          right={
            allHref ? (
              <Link
                href={allHref}
                className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center text-xs"
              >
                {t("dashboard.recentWorkouts.viewAll")}
              </Link>
            ) : undefined
          }
        />
      </CardHeader>
      <CardContent>
        {showLoading ? (
          // v1.4.43 — reserve roughly the loaded tile height
          // (3 workouts × ~3 rem rows + spacing) so the surrounding
          // dashboard layout doesn't reflow once the data lands.
          // v1.29.x — row-shaped skeletons instead of a "loading…" text
          // line, matching the sport-icon + label + day + duration shape
          // the loaded rows render.
          <div data-slot="recent-workouts-loading" className="space-y-2">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-3 px-1 py-1">
                <Skeleton className="size-7 shrink-0 rounded-full" />
                <Skeleton className="h-4 min-w-0 flex-1" />
                <Skeleton className="h-4 w-12 shrink-0" />
                <Skeleton className="h-4 w-8 shrink-0" />
              </div>
            ))}
          </div>
        ) : isError ? (
          <QueryErrorRow
            inset
            error={error}
            slot="recent-workouts-error"
            onRetry={() => void refetch()}
          />
        ) : (
          <ul className="space-y-2">
            {workouts.map((workout) => {
              const sportLabelKey = `insights.workouts.sport.${workout.sportType}`;
              const sportName =
                translateOrNull(t, sportLabelKey) ?? workout.sportType;
              return (
                <li key={workout.id}>
                  <RecordLink
                    href={`/insights/workouts/${encodeURIComponent(workout.id)}`}
                    data-slot="recent-workouts-link"
                    className="flex items-center gap-2 rounded-md px-1 py-1"
                    linkClassName="hover:bg-accent focus-visible:ring-ring/50 transition-colors focus-visible:ring-2 focus-visible:outline-none"
                  >
                    {renderRow(workout, sportName)}
                    <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                      {fmt.dateWithWeekdaySmart(workout.startedAt)}
                    </span>
                    <span className="ml-1 shrink-0 text-xs font-medium tabular-nums">
                      {formatDurationMinutes(
                        Math.round(workout.durationSec / 60),
                        t,
                      )}
                    </span>
                  </RecordLink>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
