"use client";

/**
 * v1.18.1 — per-episode detail surface (`/illness/[id]`), mirroring
 * `/labs/[biomarkerId]`. Carries the heading + neutral status, a "log a day"
 * entry, the stored note, an Edit affordance (the same capture sheet
 * pre-filled), and the retrospective correlation card (recovery-gap /
 * red-flag / pre-onset / nadir). Calm + retrospective — no prediction UI, no
 * alarming colour.
 */
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { useState } from "react";
import Link from "next/link";

import { EpisodeLinksCard } from "@/components/illness/episode-links-card";
import type { RelatedLink } from "@/lib/links/related";
import { EpisodeSymptomsCard } from "@/components/symptoms/episode-symptoms-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { RevealWhenSettled } from "@/components/ui/reveal-when-settled";
import {
  useDisplayTimezone,
  useTranslations,
  useFormatters,
} from "@/lib/i18n/context";
import { useTodayKey } from "@/components/day/use-today-key";
import { bodySiteText } from "@/components/encounters/encounter-labels";
import { canReadBodySites } from "@/hooks/use-body-sites";

import { IllnessCorrelationCard } from "./illness-correlation-card";
import { IllnessDayTimeline } from "./illness-day-timeline";
import { LogDaySheet, NewEpisodeSheet } from "./illness-sheets.lazy";
import { useLastLoggableDay } from "./last-loggable-day";
import { EpisodeMenu } from "./episode-menu";
import { useIllnessEpisode, useResolveEpisode } from "./use-illness";
import { userDayKey } from "@/lib/tz/format";

export function IllnessEpisodeDetail({ episodeId }: { episodeId: string }) {
  const { t } = useTranslations();
  // v1.36.x — logging a day, editing and resolving an episode are the
  // owner's; a delegate reads the episode.
  const { canManageDomain, sections } = useRecordCapabilities();
  // The body-site view is read in the visits' section; a grant without it
  // gets the site as text rather than a link that would be refused.
  const canOpenBodySites = canReadBodySites(sections);
  const canManageIllness = canManageDomain("illness");
  const fmt = useFormatters();
  const {
    data: episode,
    isLoading,
    isError,
    error,
    refetch,
  } = useIllnessEpisode(episodeId);
  const resolve = useResolveEpisode();

  const [logOpen, setLogOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const today = useTodayKey();
  const timeZone = useDisplayTimezone();
  const logLastDay = useLastLoggableDay(today, episode?.resolvedAt);

  if (isError) {
    return (
      <QueryErrorCard
        error={error}
        title={t("illness.loadError")}
        onRetry={() => void refetch()}
      />
    );
  }

  const active = episode ? episode.resolvedAt === null : false;
  const bodySite = episode
    ? bodySiteText(t, episode.bodySite, episode.laterality)
    : null;
  const bodySiteHref = episode?.bodySite
    ? `/care?${new URLSearchParams({
        site: episode.bodySite,
        ...(episode.laterality ? { side: episode.laterality } : {}),
      }).toString()}`
    : "/care";
  const isChronic = episode?.lifecycle === "CHRONIC_ONGOING";

  return (
    <div className="space-y-6">
      <PageHeader
        title={episode?.label ?? <Skeleton className="h-7 w-40" />}
        meta={
          episode ? (
            <span className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">
                {t(`illness.type.${episode.type}`)}
              </Badge>
              {/* A recovered episode says so in the date line beside it
                  ("recovered on …"); only an open one carries a chip. */}
              {active ? (
                <Badge variant="outline">
                  {isChronic
                    ? t("illness.status.ongoing")
                    : t("illness.status.active")}
                </Badge>
              ) : null}
              <span className="text-muted-foreground text-xs">
                {t("illness.onsetOn", {
                  date: fmt.dateShortSmart(new Date(episode.onsetAt)),
                })}
                {episode.resolvedAt
                  ? `, ${t("illness.recoveredOn", {
                      date: fmt.dateShortSmart(new Date(episode.resolvedAt)),
                    })}`
                  : ""}
              </span>
              {bodySite && !canOpenBodySites ? (
                <span className="text-foreground text-xs">{bodySite}</span>
              ) : null}
              {bodySite && canOpenBodySites ? (
                // Where on the body, in the person's own words, so foreground;
                // it opens the body-site view on that site and side.
                <Link
                  href={bodySiteHref}
                  className="text-foreground text-xs underline-offset-4 hover:underline"
                  data-slot="episode-body-site"
                >
                  {bodySite}
                </Link>
              ) : null}
            </span>
          ) : undefined
        }
        actions={
          canManageIllness ? (
            <>
              <Button
                onClick={() => setLogOpen(true)}
                className="min-h-11 sm:min-h-9"
              >
                {t("illness.logDay")}
              </Button>
              {episode ? (
                <EpisodeMenu
                  episode={episode}
                  onEdit={() => setEditOpen(true)}
                  onResolve={
                    active && !isChronic
                      ? () => resolve.mutate(episode.id)
                      : undefined
                  }
                  resolving={resolve.isPending}
                />
              ) : null}
            </>
          ) : undefined
        }
      />

      {/* Every card below has a data-shaped height (the day timeline above
          all). Revealed together once the reads settle, so none of them
          pushes the rest down while the page loads. */}
      <RevealWhenSettled
        fallback={<Skeleton className="h-96 w-full rounded-xl" />}
      >
        {episode?.note ? (
          <Card>
            <CardContent>
              <p className="text-muted-foreground text-xs font-medium">
                {t("illness.detail.note")}
              </p>
              <p className="text-foreground mt-1 text-sm whitespace-pre-wrap">
                {episode.note}
              </p>
            </CardContent>
          </Card>
        ) : null}

        {/* The per-day timeline lives only on the detail surface — the list
            rows stay clean summaries, so navigating here reveals genuinely new
            content (today's logged symptoms / impact / fever). */}
        {episode ? (
          <IllnessDayTimeline
            episodeId={episode.id}
            onLogDay={() => setLogOpen(true)}
          />
        ) : null}

        {/* v1.40 — the person's own symptoms filed against this episode or
            logged while it ran. Renders nothing when there are none. */}
        {episode ? <EpisodeSymptomsCard episode={episode} /> : null}

        {isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <IllnessCorrelationCard episodeId={episodeId} />
        )}

        {/* Everything the condition is linked to, as one tile: its
            documents, its visits, the medications that treat it and the lab
            results it shares a visit with. */}
        {episode ? (
          <EpisodeLinksCard
            episodeId={episode.id}
            related={(episode as { related?: RelatedLink[] }).related}
          />
        ) : null}
      </RevealWhenSettled>

      {episode ? (
        <>
          <LogDaySheet
            open={logOpen}
            onOpenChange={setLogOpen}
            episodeId={episode.id}
            date={logLastDay}
            onsetDate={userDayKey(new Date(episode.onsetAt), timeZone)}
          />
          <NewEpisodeSheet
            open={editOpen}
            onOpenChange={setEditOpen}
            today={today}
            editEpisode={episode}
          />
        </>
      ) : null}
    </div>
  );
}
