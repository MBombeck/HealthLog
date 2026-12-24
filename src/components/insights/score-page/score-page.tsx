"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, List, Sigma } from "lucide-react";

import { ChartSkeleton } from "@/components/charts/chart-skeleton";
import { ScoreRing } from "@/components/insights/derived/score-ring";
import { HealthScoreWithheldLine } from "@/components/insights/health-score-withheld-line";
import { bandWordKey } from "@/components/insights/derived/band-tokens";
import { SubPageShell } from "@/components/insights/sub-page-shell";
import { BackLink } from "@/components/ui/back-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { apiGet } from "@/lib/api/api-fetch";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import type {
  ScoreDetail,
  ScoreDetailId,
  ScoreMethod,
  ScoreMethodInput,
} from "@/lib/insights/score-detail/types";
import { DAY_QUERY_PARAM } from "@/lib/day/contract";
import { SCORE_HISTORY_MAX_DAYS } from "@/lib/insights/score-history-ids";
import { pageHref } from "@/lib/links/hrefs";
import { queryKeys } from "@/lib/query-keys";
import { useInsightsPresence } from "@/lib/queries/use-insights-presence";
import { importWithRetry } from "@/lib/retry-import";
import { shiftDateKey } from "@/lib/tz/format";

import { leavesScorePage } from "./score-page-leave";
import { scorePartLook } from "./score-parts";
import { scorePartMeta, type Translate } from "./score-reading";

/**
 * A score's own page: the day picker, one card with
 * the day's ring, how many parts made it and the 30-day mean beside the
 * bars of the window, then the day's parts with their reading against the
 * person's usual, each leading to its readings, and the two closing rows,
 * "All values" and "Calculation". One page for readiness, the sleep score,
 * the health score, stress and strain; web and app draw the same.
 *
 * Everything shown is served (`detail` on the derived route, feature
 * `insights.score-detail-v2`): this component picks a day and formats, it
 * never computes a value, a usual, a band or a comparison.
 */

const TIMEOUT_MS = 8_000;

type Range = "7" | "30";

interface DerivedDetailResponse {
  detail: ScoreDetail | null;
}

const ScoreDayBarsDynamic = dynamic(
  () =>
    importWithRetry(() => import("@/components/charts/chart-runtime")).then(
      (mod) => ({ default: mod.ScoreDayBars }),
    ),
  { ssr: false, loading: () => <ChartSkeleton /> },
);

const LOAD_SCORES: ReadonlySet<ScoreDetailId> = new Set([
  "STRESS_SCORE",
  "STRAIN_SCORE",
]);

export interface ScorePageProps {
  metric: ScoreDetailId;
  /** The score's name, the page's one heading. */
  title: string;
}

export function ScorePage({ metric, title }: ScorePageProps) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const { isAuthenticated } = useAuth();
  const [day, setDay] = useState<string | null>(null);
  const [range, setRange] = useState<Range>("30");
  const [sheet, setSheet] = useState<"values" | "method" | null>(null);

  const query = useQuery({
    queryKey: queryKeys.insightsScoreDetail(metric, day),
    queryFn: async (): Promise<DerivedDetailResponse> => {
      const params = new URLSearchParams({ metric });
      if (day) params.set("day", day);
      return apiGet<DerivedDetailResponse>(
        `/api/insights/derived?${params.toString()}`,
        { signal: AbortSignal.timeout(TIMEOUT_MS) },
      );
    },
    enabled: isAuthenticated,
    staleTime: 60_000,
    retry: 0,
    placeholderData: keepPreviousData,
  });
  const detail = query.data?.detail ?? null;
  const from = detail ? shiftDateKey(detail.today, -29) : null;
  // A score with no value anywhere has no page (`leavesScorePage`); an empty
  // window with older values, or a picked empty day, shows its empty day.
  const presenceQuery = useInsightsPresence(isAuthenticated, {
    detail: true,
  });
  const known = presenceQuery.isSuccess
    ? presenceQuery.data.scores?.[metric]
    : undefined;
  const settled = query.isSuccess && !query.isPlaceholderData;
  const noScore = settled && leavesScorePage({ day, detail, known });
  // The opening view with an empty window waits for presence before it
  // draws, so a score that will leave never flashes an empty day.
  const awaitingPresence =
    settled &&
    day === null &&
    detail !== null &&
    detail.days.length === 0 &&
    detail.score === null &&
    presenceQuery.isPending;
  const router = useRouter();
  useEffect(() => {
    if (noScore) router.replace(pageHref("insights"));
  }, [noScore, router]);

  const picker =
    detail && from ? (
      <DayPicker
        day={detail.day}
        today={detail.today}
        from={from}
        onPick={setDay}
      />
    ) : null;

  return (
    <SubPageShell
      title={title}
      backLink={
        <BackLink
          href={pageHref("insights")}
          label={t("insights.subPage.scoresBack")}
          dataSlot="score-page-back"
        />
      }
      headerAction={
        picker ? <div className="hidden md:flex">{picker}</div> : null
      }
    >
      <div
        data-slot="score-page"
        data-metric={metric}
        aria-busy={query.isPlaceholderData}
        className="space-y-4"
      >
        {query.isPending ? (
          <Skeleton className="h-80 w-full rounded-xl" />
        ) : query.isError ? (
          <QueryErrorRow
            error={query.error}
            slot="score-page-error"
            onRetry={() => void query.refetch()}
          />
        ) : !detail || noScore || awaitingPresence ? (
          <Skeleton className="h-80 w-full rounded-xl" />
        ) : (
          <>
            {picker ? (
              <div className="flex justify-center md:hidden">{picker}</div>
            ) : null}
            <ScoreHead
              metric={metric}
              detail={detail}
              range={range}
              onRange={setRange}
              onPick={setDay}
              title={title}
            />
            {detail.withheld.length > 0 ? (
              <HealthScoreWithheldLine pillars={detail.withheld} />
            ) : null}
            <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
              {detail.components.length > 0 ? (
                <section
                  data-slot="score-page-parts"
                  aria-labelledby="score-page-parts-title"
                  className="space-y-3"
                >
                  <GroupTitle id="score-page-parts-title">
                    {t("insights.scorePage.parts")}
                  </GroupTitle>
                  <ListGroup>
                    {detail.components.map((part) => {
                      const look = scorePartLook(metric, part.key);
                      const Icon = look?.icon ?? Sigma;
                      return (
                        <ListItem
                          key={part.key}
                          data-part={part.key}
                          icon={<RowIcon icon={Icon} />}
                          title={look ? t(look.labelKey) : part.key}
                          meta={
                            scorePartMeta(metric, part, t, fmt) ?? undefined
                          }
                          trailing={
                            part.value === null
                              ? undefined
                              : fmt.integer(part.value)
                          }
                          href={part.valuesRoute ?? undefined}
                        />
                      );
                    })}
                  </ListGroup>
                </section>
              ) : null}
              <div className="space-y-3">
                {detail.components.length > 0 ? (
                  <GroupTitle hidden>
                    {t("insights.scorePage.parts")}
                  </GroupTitle>
                ) : null}
                <ListGroup data-slot="score-page-closing">
                  <ListItem
                    data-row="all-values"
                    icon={<RowIcon icon={List} />}
                    title={t("insights.scorePage.allValues")}
                    trailing={fmt.integer(detail.days.length)}
                    onSelect={() => setSheet("values")}
                  />
                  <ListItem
                    data-row="method"
                    icon={<RowIcon icon={Sigma} />}
                    title={t("insights.scorePage.calculation")}
                    onSelect={() => setSheet("method")}
                  />
                </ListGroup>
              </div>
            </div>
            <ValuesSheet
              open={sheet === "values"}
              onOpenChange={(open) => setSheet(open ? "values" : null)}
              metric={metric}
              detail={detail}
              onPick={(picked) => {
                setDay(picked);
                setSheet(null);
              }}
            />
            <MethodSheet
              open={sheet === "method"}
              onOpenChange={(open) => setSheet(open ? "method" : null)}
              metric={metric}
              method={detail.method}
            />
          </>
        )}
      </div>
    </SubPageShell>
  );
}

/** The glyph tile a row leads with. */
function RowIcon({ icon: Icon }: { icon: typeof Sigma }) {
  return (
    <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
      <Icon className="size-4" aria-hidden />
    </span>
  );
}

/**
 * A group's heading above its card. `hidden` keeps its height without
 * showing it, so the closing rows beside the parts start on the parts' line.
 */
function GroupTitle({
  id,
  hidden = false,
  children,
}: {
  id?: string;
  hidden?: boolean;
  children: React.ReactNode;
}) {
  if (hidden) {
    return (
      <p
        aria-hidden
        className="invisible hidden px-1 text-sm font-semibold md:block"
      >
        {children}
      </p>
    );
  }
  return (
    <h2 id={id} className="text-foreground px-1 text-sm font-semibold">
      {children}
    </h2>
  );
}

/** ‹ Today, 29.11. › — one day back or forward inside the window. */
function DayPicker({
  day,
  today,
  from,
  onPick,
}: {
  day: string;
  today: string;
  from: string;
  onPick: (day: string) => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const date = fmt.dateShortSmartCalendar(day);
  const label =
    day === today
      ? t("insights.scorePage.today", { date })
      : day === shiftDateKey(today, -1)
        ? t("insights.scorePage.yesterday", { date })
        : fmt.dateWithWeekdaySmart(`${day}T12:00:00Z`);
  return (
    <div data-slot="score-day-picker" className="flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="text-muted-foreground size-9"
        aria-label={t("insights.scorePage.previousDay")}
        disabled={day <= from}
        onClick={() => onPick(shiftDateKey(day, -1))}
      >
        <ChevronLeft className="size-4" aria-hidden />
      </Button>
      <span
        data-slot="score-day-picker-label"
        aria-live="polite"
        className="text-foreground min-w-28 text-center text-sm font-medium tabular-nums"
      >
        {label}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="text-muted-foreground size-9"
        aria-label={t("insights.scorePage.nextDay")}
        disabled={day >= today}
        onClick={() => onPick(shiftDateKey(day, 1))}
      >
        <ChevronRight className="size-4" aria-hidden />
      </Button>
    </div>
  );
}

/**
 * The lines the bars are drawn against, read from the served criteria: the
 * edges of the best two bands, and the top of the scale.
 */
function bandLines(method: ScoreMethod): {
  floors: number[];
  ceiling: number | null;
} {
  const [best, middle] = method.criteria;
  if (!best || !middle) return { floors: [], ceiling: null };
  const ceiling = Math.max(...method.criteria.map((c) => c.range.max));
  const higherBetter = best.range.max >= middle.range.max;
  return {
    floors: higherBetter
      ? [best.range.min, middle.range.min]
      : [best.range.max, middle.range.max],
    ceiling,
  };
}

/** The card at the top: ring, the day's two lines, the range, the bars. */
function ScoreHead({
  metric,
  detail,
  range,
  onRange,
  onPick,
  title,
}: {
  metric: ScoreDetailId;
  detail: ScoreDetail;
  range: Range;
  onRange: (range: Range) => void;
  onPick: (day: string) => void;
  title: string;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const load = LOAD_SCORES.has(metric);
  // The week shown ends today, or a few days past a picked day further back.
  const weekEnd =
    detail.day < shiftDateKey(detail.today, -6)
      ? shiftDateKey(detail.day, 3)
      : detail.today;
  const to = range === "30" ? detail.today : weekEnd;
  const from = shiftDateKey(to, range === "30" ? -29 : -6);
  const origin = detail.method.origin;
  // The one comparison beside the day's score: the window's mean, a value.
  const meanLine =
    detail.comparison.mean30 === null
      ? null
      : t("insights.scorePage.mean30", {
          value: fmt.integer(detail.comparison.mean30),
        });
  const firstLine =
    detail.coverage.required > 1
      ? t("insights.scorePage.coverage", {
          present: detail.coverage.present,
          required: detail.coverage.required,
        })
      : origin === "device"
        ? t("insights.scores.origin.device")
        : origin === "estimate"
          ? t("insights.scores.origin.estimate")
          : null;

  return (
    <Card data-slot="score-page-head" className="gap-3 md:gap-4">
      <CardContent className="space-y-3 md:space-y-4">
        <div className="flex items-center gap-3.5">
          <ScoreRing
            score={detail.score}
            band={detail.band}
            load={load}
            size="detail"
            flat
          />
          <div className="min-w-0 flex-1">
            {firstLine ? (
              <p
                data-slot="score-page-coverage"
                className="text-foreground truncate text-sm font-medium"
              >
                {firstLine}
              </p>
            ) : null}
            {meanLine ? (
              <p
                data-slot="score-page-mean"
                className="text-muted-foreground truncate text-xs tabular-nums"
              >
                {meanLine}
              </p>
            ) : null}
          </div>
          <Segmented<Range>
            size="sm"
            slot="score-page-range"
            label={t("insights.scorePage.range")}
            value={range}
            onChange={onRange}
            options={[
              { value: "7", label: t("charts.days7Label") },
              { value: "30", label: t("charts.days30Label") },
            ]}
          />
        </div>
        {detail.days.length > 0 ? (
          <ScoreDayBarsDynamic
            days={detail.days}
            from={from}
            to={to}
            selected={detail.day}
            onSelect={onPick}
            {...bandLines(detail.method)}
            label={title}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}

type HistoryRange = "30" | "90" | "all";

const HISTORY_DAYS: Record<HistoryRange, number> = {
  "30": 30,
  "90": 90,
  all: SCORE_HISTORY_MAX_DAYS,
};

interface ScoreHistoryResponse {
  points: Array<{ day: string; value: number }>;
}

/**
 * "All values": every scored day, newest first, over 30 or 90 days or the
 * whole record (`/api/insights/score-history`). A day of the page's window
 * picks it on the page; an older day opens in the day view.
 */
function ValuesSheet({
  open,
  onOpenChange,
  metric,
  detail,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  metric: ScoreDetailId;
  detail: ScoreDetail;
  onPick: (day: string) => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const pathname = usePathname();
  const [range, setRange] = useState<HistoryRange>("30");
  const days = HISTORY_DAYS[range];
  const history = useQuery({
    queryKey: queryKeys.insightsScoreHistory(metric, days),
    queryFn: () =>
      apiGet<ScoreHistoryResponse>(
        `/api/insights/score-history?${new URLSearchParams({
          score: metric,
          days: String(days),
        }).toString()}`,
        { signal: AbortSignal.timeout(TIMEOUT_MS) },
      ),
    enabled: open,
    staleTime: 60_000,
    retry: 0,
    placeholderData: keepPreviousData,
  });
  const from = shiftDateKey(detail.today, -29);
  const points = range === "30" ? detail.days : (history.data?.points ?? []);
  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("insights.scorePage.allValues")}
    >
      <div className="space-y-3">
        <Segmented<HistoryRange>
          size="sm"
          stretch
          slot="score-page-values-range"
          label={t("insights.scorePage.range")}
          value={range}
          onChange={setRange}
          options={[
            { value: "30", label: t("charts.days30Label") },
            { value: "90", label: t("charts.days90Label") },
            { value: "all", label: t("insights.scorePage.rangeAll") },
          ]}
        />
        {range !== "30" && history.isError ? (
          <QueryErrorRow
            error={history.error}
            slot="score-page-values-error"
            onRetry={() => void history.refetch()}
          />
        ) : (
          <ListGroup data-slot="score-page-values" data-range={range}>
            {[...points].reverse().map((d) => (
              <ListItem
                key={d.day}
                data-day={d.day}
                title={fmt.dateWithWeekdaySmart(`${d.day}T12:00:00Z`)}
                trailing={fmt.integer(d.value)}
                {...(d.day >= from
                  ? { onSelect: () => onPick(d.day) }
                  : { href: `${pathname}?${DAY_QUERY_PARAM}=${d.day}` })}
              />
            ))}
          </ListGroup>
        )}
      </div>
    </ResponsiveSheet>
  );
}

/** One input's window, as its criteria row says it. */
function windowText(input: ScoreMethodInput, t: Translate): string {
  const unit = input.window.unit;
  const count = input.window.count;
  const against = input.window.against;
  if (count === 1) {
    return against === null
      ? t(
          unit === "night"
            ? "insights.scorePage.window.lastNight"
            : "insights.scorePage.window.lastDay",
        )
      : t(
          unit === "night"
            ? "insights.scorePage.window.lastNightAgainst"
            : "insights.scorePage.window.lastDayAgainst",
          { days: against },
        );
  }
  if (against !== null) {
    return t(
      unit === "night"
        ? "insights.scorePage.window.nightsAgainst"
        : "insights.scorePage.window.daysAgainst",
      { count, days: against },
    );
  }
  return t(
    unit === "night"
      ? "insights.scorePage.window.nights"
      : "insights.scorePage.window.days",
    { count },
  );
}

/** "Calculation": the method as criteria rows, no sentence around them. */
function MethodSheet({
  open,
  onOpenChange,
  metric,
  method,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  metric: ScoreDetailId;
  method: ScoreMethod;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const load = LOAD_SCORES.has(metric);
  const origin =
    method.origin === "computed"
      ? t("insights.scorePage.origin.computed")
      : method.origin === "device"
        ? t("insights.scores.origin.device")
        : t("insights.scores.origin.estimate");
  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("insights.scorePage.calculation")}
    >
      <div data-slot="score-method-sheet" className="space-y-4">
        <MethodGroup title={t("insights.scorePage.methodOrigin")}>
          <ListItem data-row="origin" title={origin} />
        </MethodGroup>
        {method.inputs.length > 0 ? (
          <MethodGroup title={t("insights.scorePage.methodInputs")}>
            {method.inputs.map((input) => {
              const look = scorePartLook(metric, input.key);
              return (
                <ListItem
                  key={input.key}
                  data-input={input.key}
                  title={look ? t(look.labelKey) : input.key}
                  meta={windowText(input, t)}
                  trailing={
                    input.weight === null
                      ? undefined
                      : fmt.percent(input.weight, 0)
                  }
                />
              );
            })}
          </MethodGroup>
        ) : null}
        {method.criteria.length > 0 ? (
          <MethodGroup title={t("insights.scorePage.methodCriteria")}>
            {method.criteria.map((criterion) => (
              <ListItem
                key={criterion.band}
                data-band={criterion.band}
                title={t("insights.scorePage.criterionRange", {
                  min: criterion.range.min,
                  max: criterion.range.max,
                })}
                trailing={t(bandWordKey(criterion.band, load))}
              />
            ))}
            {method.minimum ? (
              <ListItem
                data-row="minimum"
                title={t("insights.scorePage.minimum")}
                trailing={t("insights.scorePage.coverage", {
                  present: method.minimum.count,
                  required: method.minimum.of,
                })}
              />
            ) : null}
          </MethodGroup>
        ) : null}
        {method.standard || method.references.length > 0 ? (
          <MethodGroup title={t("insights.scorePage.methodSource")}>
            {method.standard ? (
              <ListItem
                data-row="standard"
                title={method.standard.name}
                onSelect={() => {
                  if (method.standard) {
                    window.open(method.standard.url, "_blank", "noopener");
                  }
                }}
              />
            ) : null}
            {method.references.map((source) => (
              <ListItem
                key={source.key}
                data-row="reference"
                data-input={source.key}
                title={source.name}
                onSelect={() => window.open(source.url, "_blank", "noopener")}
              />
            ))}
          </MethodGroup>
        ) : null}
      </div>
    </ResponsiveSheet>
  );
}

function MethodGroup({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <h3 className="text-foreground px-1 text-sm font-semibold">{title}</h3>
      <ListGroup>{children}</ListGroup>
    </section>
  );
}
