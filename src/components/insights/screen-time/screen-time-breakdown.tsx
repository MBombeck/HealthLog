"use client";

import { Smartphone } from "lucide-react";

import { ChartSkeleton } from "@/components/charts/chart-skeleton";
import { ChartErrorState } from "@/components/charts/chart-error-state";
import { TileHeader } from "@/components/insights/tile-header";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { formatDurationMinutes } from "@/lib/i18n/duration";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { useScreenTimeDays } from "@/lib/queries/use-screen-time";
import type { ScreenTimeCategory } from "@/lib/screen-time/categories";
import type { ScreenTimeDayDto } from "@/lib/validations/screen-time";

const CATEGORY_LABEL_KEYS: Record<ScreenTimeCategory, string> = {
  social: "insights.screenTime.category.social",
  video: "insights.screenTime.category.video",
  game: "insights.screenTime.category.game",
  audio: "insights.screenTime.category.audio",
  news: "insights.screenTime.category.news",
  productivity: "insights.screenTime.category.productivity",
  maps: "insights.screenTime.category.maps",
  image: "insights.screenTime.category.image",
  accessibility: "insights.screenTime.category.accessibility",
  other: "insights.screenTime.category.other",
};

/** The week the breakdown covers, today included. */
const WEEK = 7;
/** Apps listed at most. */
const TOP_APPS = 10;

interface Summary {
  eveningAvg: number | null;
  unlocksAvg: number | null;
  categories: Array<[ScreenTimeCategory, number]>;
  apps: Array<{ key: string; name: string; minutes: number }>;
}

function average(values: number[]): number | null {
  return values.length === 0
    ? null
    : values.reduce((a, b) => a + b, 0) / values.length;
}

/**
 * The week in one place. Averages are over complete days only, so the
 * running day does not pull them down; minutes per category and per app are
 * summed over every day the phone sent, today's so far included.
 */
export function summariseWeek(days: readonly ScreenTimeDayDto[]): Summary {
  const complete = days.filter((d) => !d.partial);
  const categories = new Map<ScreenTimeCategory, number>();
  const apps = new Map<string, { name: string; minutes: number }>();
  for (const day of days) {
    for (const [key, minutes] of Object.entries(day.categories) as Array<
      [ScreenTimeCategory, number | undefined]
    >) {
      categories.set(key, (categories.get(key) ?? 0) + (minutes ?? 0));
    }
    for (const app of day.apps ?? []) {
      const prior = apps.get(app.package);
      apps.set(app.package, {
        name: app.label ?? prior?.name ?? app.package,
        minutes: (prior?.minutes ?? 0) + app.minutes,
      });
    }
  }
  return {
    eveningAvg: average(
      complete.flatMap((d) =>
        d.eveningMinutes === null ? [] : [d.eveningMinutes],
      ),
    ),
    unlocksAvg: average(
      complete.flatMap((d) => (d.unlocks === null ? [] : [d.unlocks])),
    ),
    categories: [...categories.entries()]
      .filter(([, m]) => m > 0)
      .sort((a, b) => b[1] - a[1]),
    apps: [...apps.entries()]
      .map(([key, a]) => ({ key, ...a }))
      .sort((a, b) => b.minutes - a.minutes)
      .slice(0, TOP_APPS),
  };
}

function Bars({
  rows,
  label,
}: {
  rows: Array<{ key: string; name: string; minutes: number }>;
  label: (minutes: number) => string;
}) {
  const max = Math.max(1, ...rows.map((r) => r.minutes));
  return (
    <ul className="space-y-2">
      {rows.map((row) => (
        <li key={row.key} className="space-y-1">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate">{row.name}</span>
            <span className="text-muted-foreground shrink-0 tabular-nums">
              {label(row.minutes)}
            </span>
          </div>
          <div className="bg-muted h-1.5 overflow-hidden rounded-full">
            <div
              className="bg-chart-4 h-full rounded-full"
              style={{ width: `${(row.minutes / max) * 100}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Beneath the screen-time chart, one card each: the evening share and the
 * unlocks, what the week's minutes went to by app category and, when the
 * phone sends them, by app. That the figures are Android's usage data, which
 * Digital Wellbeing may count slightly differently, is the docs' job.
 */
export function ScreenTimeBreakdown() {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const query = useScreenTimeDays(WEEK);
  const title = t("insights.screenTime.breakdown.title");
  const minutes = (m: number) => formatDurationMinutes(m, t);

  if (query.isPending) return <ChartSkeleton />;
  if (query.isError) {
    return (
      <ChartErrorState
        error={query.error}
        title={t("charts.errorTitle")}
        actionLabel={t("common.retry")}
        actionContext={title}
        onAction={() => void query.refetch()}
      />
    );
  }
  const days = query.data?.days ?? [];
  if (days.length === 0) return null;
  const week = summariseWeek(days);

  const hasFigures = week.eveningAvg !== null || week.unlocksAvg !== null;

  // One card per part, each with its own title: no subheadings inside a card.
  return (
    <>
      {hasFigures ? (
        <Card data-slot="screen-time-breakdown">
          <CardHeader>
            <TileHeader icon={Smartphone} title={title} titleAs="h2" />
          </CardHeader>
          <CardContent>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
              {week.eveningAvg !== null ? (
                <div>
                  <dt className="text-muted-foreground text-xs">
                    {t("insights.screenTime.breakdown.evening")}
                  </dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {minutes(Math.round(week.eveningAvg))}
                  </dd>
                </div>
              ) : null}
              {week.unlocksAvg !== null ? (
                <div>
                  <dt className="text-muted-foreground text-xs">
                    {t("insights.screenTime.breakdown.unlocks")}
                  </dt>
                  <dd className="text-lg font-semibold tabular-nums">
                    {fmt.number(Math.round(week.unlocksAvg), 0)}
                  </dd>
                </div>
              ) : null}
            </dl>
          </CardContent>
        </Card>
      ) : null}
      {week.categories.length > 0 ? (
        <Card data-slot="screen-time-categories">
          <CardHeader>
            <TileHeader
              title={t("insights.screenTime.breakdown.categories")}
              titleAs="h2"
              // The card above names the week; without it this one does.
              right={
                hasFigures ? undefined : (
                  <span className="text-muted-foreground text-xs">{title}</span>
                )
              }
            />
          </CardHeader>
          <CardContent>
            <Bars
              label={minutes}
              rows={week.categories.map(([key, m]) => ({
                key,
                name: t(CATEGORY_LABEL_KEYS[key]),
                minutes: m,
              }))}
            />
          </CardContent>
        </Card>
      ) : null}
      {week.apps.length > 0 ? (
        <Card data-slot="screen-time-apps">
          <CardHeader>
            <TileHeader
              title={t("insights.screenTime.breakdown.apps")}
              titleAs="h2"
            />
          </CardHeader>
          <CardContent>
            <Bars label={minutes} rows={week.apps} />
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
