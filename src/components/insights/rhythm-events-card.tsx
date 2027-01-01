"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, HeartPulse, Footprints, Wind, Info, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { useAuth } from "@/hooks/use-auth";
import { useDismissedHints } from "@/hooks/use-dismissed-hints";
import { Button } from "@/components/ui/button";
import { queryKeys } from "@/lib/query-keys";
import { apiGetList } from "@/lib/api/api-fetch";
import { ListCapNotice } from "@/components/ui/list-cap-notice";
import { useTranslations, useFormatters } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";
import { SectionHeading } from "@/components/ui/section-heading";
import { InsightSectionCard } from "./insight-section-card";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { DayLinkAt } from "@/components/day/day-link";

/**
 * v1.10.0 — device-flagged event awareness surface (categorical events,
 * WX-B).
 *
 * A timeline of the on-device notifications the user's wearable (Apple
 * Watch / Withings ScanWatch) already produced and synced —
 * irregular-rhythm / high-HR / low-HR / walking-steadiness /
 * breathing-disturbance.
 *
 * Regulatory framing (load-bearing, do not soften): this surface is
 * AWARENESS / SCREENING of the DEVICE's own decision. It reflects ONLY the
 * classification RESULT the device's FDA-cleared / CE-marked on-device
 * algorithm produced. HealthLog never re-classifies and never emits a
 * diagnosis of its own. The disclaimer below states this verbatim; it is a
 * permanent, non-dismissible part of the surface.
 *
 * Data-availability-gated: the card un-mounts entirely (`return null`) when
 * there is nothing new to show — never an empty / alarming card. What is new
 * the server decides (`src/lib/insights/device-notice-card.ts`): the last
 * thirty days, minus what this person has put away. Older notices stay in the
 * measurement list.
 */

interface RhythmEvent {
  id: string;
  type: string;
  classification: string | null;
  occurredAt: string;
  source: string;
  deviceType: string | null;
}

interface RhythmEventsResponse {
  events: RhythmEvent[];
  hasEvents: boolean;
  /** Which of `events` the card shows, resolved by the server. */
  card: { days: number; eventIds: string[]; putAwayId: string | null };
}

const EVENT_ICONS: Record<string, LucideIcon> = {
  IRREGULAR_RHYTHM_NOTIFICATION: Activity,
  HIGH_HEART_RATE_EVENT: HeartPulse,
  LOW_HEART_RATE_EVENT: HeartPulse,
  HYPERTENSION_EVENT: HeartPulse,
  LOW_CARDIO_FITNESS_EVENT: HeartPulse,
  WALKING_STEADINESS_EVENT: Footprints,
  BREATHING_DISTURBANCE_EVENT: Wind,
};

const EVENT_LABEL_KEYS: Record<string, string> = {
  IRREGULAR_RHYTHM_NOTIFICATION: "insights.rhythmEvents.event.irregularRhythm",
  HIGH_HEART_RATE_EVENT: "insights.rhythmEvents.event.highHeartRate",
  LOW_HEART_RATE_EVENT: "insights.rhythmEvents.event.lowHeartRate",
  HYPERTENSION_EVENT: "insights.rhythmEvents.event.hypertension",
  LOW_CARDIO_FITNESS_EVENT: "insights.rhythmEvents.event.lowCardioFitness",
  WALKING_STEADINESS_EVENT: "insights.rhythmEvents.event.walkingSteadiness",
  BREATHING_DISTURBANCE_EVENT:
    "insights.rhythmEvents.event.breathingDisturbance",
};

/**
 * The device's verdict, surfaced verbatim. Each line is framed as the
 * device's decision ("Your device flagged …"), never HealthLog's.
 */
const CLASSIFICATION_LABEL_KEYS: Record<string, string> = {
  IRREGULAR: "insights.rhythmEvents.verdict.irregular",
  NOT_DETECTED: "insights.rhythmEvents.verdict.notDetected",
  INCONCLUSIVE: "insights.rhythmEvents.verdict.inconclusive",
  LOW: "insights.rhythmEvents.verdict.low",
  VERY_LOW: "insights.rhythmEvents.verdict.veryLow",
  FIRED: "insights.rhythmEvents.verdict.fired",
  LOW_FITNESS: "insights.rhythmEvents.verdict.lowFitness",
};

interface RhythmEventsCardProps {
  enabled?: boolean;
  className?: string;
}

export function RhythmEventsCard({
  enabled = true,
  className,
}: RhythmEventsCardProps) {
  const { isAuthenticated } = useAuth();
  const { t } = useTranslations();
  const fmt = useFormatters();
  const hints = useDismissedHints();
  const queryClient = useQueryClient();

  const {
    data: page,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: queryKeys.insightsRhythmEvents(),
    // The ApiError passes through untouched: the error row reads its status
    // to tell an ended session from a real failure.
    queryFn: () =>
      apiGetList<RhythmEventsResponse>("/api/insights/rhythm-events"),
    enabled: enabled && isAuthenticated,
  });
  const data = page?.data;

  // A failed read is said, never swallowed: this card carries health alerts,
  // and silently rendering nothing on an error would hide them.
  if (isError && !data) {
    return (
      <section
        data-slot="rhythm-events-section"
        aria-label={t("insights.rhythmEvents.sectionTitle")}
        className={cn("space-y-3", className)}
      >
        <SectionHeading
          icon={Activity}
          title={t("insights.rhythmEvents.sectionTitle")}
        />
        <QueryErrorRow
          error={error}
          slot="rhythm-events-error"
          message={t("insights.rhythmEvents.loadError")}
          onRetry={() => void refetch()}
        />
      </section>
    );
  }

  // Data-availability gate — never paint an empty / alarming card.
  const putAwayId = data?.card?.putAwayId;
  if (isLoading || !data || !putAwayId) return null;
  if (hints.ids.includes(putAwayId)) return null;
  const shownIds = new Set(data.card.eventIds);
  const events = data.events.filter((event) => shownIds.has(event.id));

  async function putAway(id: string) {
    if (await hints.dismiss(id)) {
      await queryClient.invalidateQueries({
        queryKey: queryKeys.insightsRhythmEvents(),
      });
    }
  }

  return (
    <section
      data-slot="rhythm-events-section"
      aria-label={t("insights.rhythmEvents.sectionTitle")}
      className={cn("space-y-3", className)}
    >
      <SectionHeading
        icon={Activity}
        title={t("insights.rhythmEvents.sectionTitle")}
        action={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => void putAway(putAwayId)}
            aria-label={t("insights.rhythmEvents.dismiss")}
            title={t("insights.rhythmEvents.dismiss")}
            data-slot="rhythm-events-dismiss"
            className="shrink-0"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        }
      />
      <InsightSectionCard slot="rhythm-events-card">
        <ol data-slot="rhythm-events-timeline" className="space-y-3">
          {events.map((event) => {
            const Icon = EVENT_ICONS[event.type] ?? Activity;
            const labelKey = EVENT_LABEL_KEYS[event.type];
            const label = labelKey ? t(labelKey) : event.type;
            const verdictKey = event.classification
              ? CLASSIFICATION_LABEL_KEYS[event.classification]
              : undefined;
            const verdict = verdictKey ? t(verdictKey) : null;
            return (
              <li
                key={event.id}
                data-slot="rhythm-event-row"
                data-event-type={event.type}
                className="border-border/60 flex items-start gap-3 border-b pb-3 last:border-b-0 last:pb-0"
              >
                <span className="bg-muted text-muted-foreground mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full">
                  <Icon className="size-4" />
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <p className="text-foreground text-sm font-medium">{label}</p>
                  {verdict && (
                    <p
                      data-slot="rhythm-event-verdict"
                      className="text-muted-foreground text-sm"
                    >
                      {verdict}
                    </p>
                  )}
                  <p className="text-muted-foreground text-xs">
                    {/* v1.42 — the date opens the day around the event. */}
                    <DayLinkAt at={event.occurredAt} size="xs">
                      {fmt.dateTime(new Date(event.occurredAt))}
                    </DayLinkAt>
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
        {/* The list is cut only when the cut falls inside the days shown. */}
        <ListCapNotice
          cap={events.length === data.events.length ? page?.cap : null}
        />

        {/* Load-bearing regulatory disclaimer — permanent, non-dismissible.
          Plain React text children (no markdown library — XSS rule). */}
        <div
          data-slot="rhythm-events-disclaimer"
          role="note"
          className="bg-muted/50 text-muted-foreground flex items-start gap-2 rounded-lg p-3 text-xs"
        >
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <p>{t("insights.rhythmEvents.disclaimer")}</p>
        </div>
      </InsightSectionCard>
    </section>
  );
}
