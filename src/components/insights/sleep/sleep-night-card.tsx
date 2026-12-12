"use client";

import { useMemo, useState, type ComponentProps } from "react";
import dynamic from "next/dynamic";
import { ChevronLeft, ChevronRight, Moon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { TileHeader } from "@/components/insights/tile-header";
import { ChartErrorBoundary } from "@/components/charts/chart-error-state";
import { ChartSkeleton } from "@/components/charts/chart-skeleton";
import {
  SleepSourceDiscrepancyMarker,
  sourceDisplayName,
} from "@/components/insights/sleep-source-discrepancy-marker";
import { useSleepNight } from "@/hooks/use-sleep-night";
import { SleepNightRating } from "@/components/insights/sleep/sleep-rating";
import {
  SleepNightOverlayChips,
  SleepNightOverlayFacts,
  useNightOverlays,
} from "@/components/insights/sleep/sleep-night-overlays";
import {
  useDateFormatPreference,
  useDisplayTimezone,
  useFormatters,
  useTimeFormatPreference,
  useTranslations,
} from "@/lib/i18n/context";
import { makeFormatters } from "@/lib/format-locale";
import { formatDurationMinutes } from "@/lib/i18n/duration";
import { importWithRetry } from "@/lib/retry-import";
import {
  hasHypnogramTrack,
  hypnogramLayout,
  shiftNightKey,
  type HypnogramStage,
} from "@/lib/sleep/hypnogram-layout";

// Recharts loads through the one shared chart chunk; the skeleton holds the
// chart's place while it does.
const SleepHypnogramChartLazy = dynamic(
  () =>
    importWithRetry(() => import("@/components/charts/chart-runtime")).then(
      (mod) => ({ default: mod.SleepHypnogramChart }),
    ),
  { ssr: false, loading: () => <ChartSkeleton /> },
);
function SleepHypnogramChart(
  props: ComponentProps<typeof SleepHypnogramChartLazy>,
) {
  return (
    <ChartErrorBoundary>
      <SleepHypnogramChartLazy {...props} />
    </ChartErrorBoundary>
  );
}

/**
 * The sleep page's night timeline (#1419): one night's stages over clock
 * time, with a step back and forward through the nights.
 *
 * It opens on the most recent night with a main sleep and reads every other
 * night by its wake day from `GET /api/sleep/night`, which already picked
 * one source per night, so two trackers' timelines never overlay. The
 * per-stage totals stay in the stacked bar below; this card adds the order
 * the stages came in, which the bar cannot show.
 *
 * A night that holds stage totals without their order gets a note instead
 * of a chart, and no awakenings count. The server decides that per night
 * from the shape of the spans (`reconstructed`: Garmin and Oura's fallback
 * stamp every total on the wake instant, WHOOP and Polar lay them out in a
 * fixed order); drawing either would invent a progression. When another
 * writer of the same sleep recorded its order (the WHOOP app writes the
 * night's asleep and awake times to Apple Health), the server serves that as
 * `timeline` and the card draws it, named as that writer's, beside the
 * night's own source.
 *
 * The axis reads in the night's own zone when the readings carry one and in
 * the profile zone otherwise.
 *
 * Under a drawn timeline, toggles lay the night's pulse, HRV, breathing,
 * SpO2 or temperature over the stages as lines, from the series the server
 * resolved for that night (`sleep-night-overlays.tsx`).
 */
export function SleepNightCard({ enabled }: { enabled: boolean }) {
  const { t, locale } = useTranslations();
  const fmt = useFormatters();
  const profileZone = useDisplayTimezone();
  const timeFormat = useTimeFormatPreference();
  const dateFormat = useDateFormatPreference();
  /** `undefined` is the latest night; a key is a night stepped to. */
  const [night, setNight] = useState<string | undefined>(undefined);
  // The latest night bounds the forward step. It is the same cached read
  // as the opening night, so stepping costs no second request for it.
  const latestQuery = useSleepNight(undefined, enabled);
  const query = useSleepNight(night, enabled);
  const latest = latestQuery.data?.night ?? null;
  const data = query.data;
  const shownNight = data?.night ?? night ?? null;

  const session = data?.main ?? null;
  const timeZone = session?.timeZone ?? profileZone;
  const axisFormat = useMemo(
    () => makeFormatters(locale, timeZone, timeFormat, dateFormat),
    [locale, timeZone, timeFormat, dateFormat],
  );
  // A night of stage totals is drawn from the order another writer of the
  // same sleep recorded, when the server found one; the totals stay the
  // night's own.
  const borrowed = session?.reconstructed ? (session.timeline ?? null) : null;
  const drawn = borrowed ?? session;
  const layout = useMemo(
    () => hypnogramLayout(drawn?.segments ?? []),
    [drawn?.segments],
  );
  const track = session
    ? hasHypnogramTrack(layout, session.reconstructed && !borrowed)
    : false;
  const asleepLabel = session
    ? formatDurationMinutes(session.asleepMinutes, t)
    : "";

  const stageLabels: Record<HypnogramStage, string> = {
    AWAKE: t("insights.sleep.stages.awake"),
    IN_BED: t("insights.sleep.stages.inBed"),
    ASLEEP: t("insights.sleep.stages.asleep"),
    REM: t("insights.sleep.stages.rem"),
    CORE: t("insights.sleep.stages.core"),
    DEEP: t("insights.sleep.stages.deep"),
  };

  const overlayState = useNightOverlays(track ? data?.overlays : null, enabled);

  const canStepForward =
    shownNight !== null && latest !== null && shownNight < latest;
  const nav = (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={shownNight === null}
        aria-label={t("insights.sleep.hypnogram.previous")}
        data-slot="sleep-hypnogram-previous"
        onClick={() => shownNight && setNight(shiftNightKey(shownNight, -1))}
      >
        <ChevronLeft />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={!canStepForward}
        aria-label={t("insights.sleep.hypnogram.next")}
        data-slot="sleep-hypnogram-next"
        onClick={() => {
          if (!shownNight || !latest) return;
          const next = shiftNightKey(shownNight, 1);
          setNight(next >= latest ? undefined : next);
        }}
      >
        <ChevronRight />
      </Button>
    </div>
  );

  return (
    <Card data-slot="sleep-hypnogram" className="gap-3">
      <CardHeader>
        <TileHeader
          icon={Moon}
          title={t("insights.sleep.hypnogram.title")}
          right={nav}
        />
        {shownNight ? (
          <p
            className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-xs"
            data-slot="sleep-hypnogram-meta"
          >
            <span>
              {t("insights.sleep.hypnogram.wokeOn", {
                date: fmt.dateWithWeekdaySmart(
                  new Date(`${shownNight}T12:00:00.000Z`),
                ),
              })}
            </span>
            {session ? (
              <>
                <span data-slot="sleep-hypnogram-summary">
                  {session.reconstructed
                    ? t("insights.sleep.hypnogram.asleepOnly", {
                        asleep: asleepLabel,
                      })
                    : t("insights.sleep.hypnogram.summary", {
                        asleep: asleepLabel,
                        awakenings: session.awakenings,
                      })}
                </span>
                <SleepSourceDiscrepancyMarker
                  discrepancy={session.sourceDiscrepancy}
                />
                {session.source ? (
                  <span data-slot="sleep-hypnogram-source">
                    {t("insights.sleep.hypnogram.source", {
                      source: sourceDisplayName(session.source, null, t),
                    })}
                  </span>
                ) : null}
                {borrowed?.source ? (
                  <span data-slot="sleep-hypnogram-timeline-source">
                    {t("insights.sleep.hypnogram.timelineSource", {
                      source: sourceDisplayName(
                        borrowed.source,
                        borrowed.deviceType,
                        t,
                      ),
                    })}
                  </span>
                ) : null}
              </>
            ) : null}
          </p>
        ) : null}
      </CardHeader>
      <CardContent>
        {query.isError ? (
          <QueryErrorRow
            inset
            error={query.error}
            onRetry={query.refetch}
            slot="sleep-hypnogram-error"
          />
        ) : data === undefined ? (
          <ChartSkeleton />
        ) : !session ? (
          <EmptyState
            variant="plain"
            data-slot="sleep-hypnogram-empty"
            title={t("insights.sleep.hypnogram.empty")}
          />
        ) : track ? (
          <SleepHypnogramChart
            layout={layout}
            fromMs={Date.parse((drawn ?? session).start)}
            toMs={Date.parse((drawn ?? session).end)}
            timeZone={timeZone}
            stageLabels={stageLabels}
            formatTime={(ms) => axisFormat.time(new Date(ms))}
            ariaLabel={t("insights.sleep.hypnogram.ariaLabel", {
              asleep: asleepLabel,
              awakenings: (borrowed ?? session).awakenings,
            })}
            overlay={overlayState.chartOverlay}
          />
        ) : (
          <EmptyState
            variant="plain"
            data-slot="sleep-hypnogram-estimate-note"
            title={
              session.reconstructed
                ? t("insights.sleep.hypnogram.estimateNote")
                : t("insights.sleep.hypnogram.noStages")
            }
          />
        )}
        {track && !query.isError ? (
          <div className="mt-3 flex flex-col gap-3 empty:hidden">
            <SleepNightOverlayChips state={overlayState} />
            <SleepNightOverlayFacts state={overlayState} />
          </div>
        ) : null}
        {session && shownNight && !query.isError ? (
          <SleepNightRating night={shownNight} rating={data?.rating ?? null} />
        ) : null}
      </CardContent>
    </Card>
  );
}
