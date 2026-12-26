"use client";

/**
 * "Termine" — the visits half of the checkups page.
 *
 * Two lists rather than one, and the split is the server's: upcoming reads
 * soonest-first, past reads newest-first, and the API resolves both so the
 * ordering lives in one place. A client that split and re-sorted one array
 * would be the second place it lives.
 *
 * No new nav entry and no new route. `/care` already owns exactly the right
 * sentence — when do I have to do what, where — and is deliberately not module
 * gated, which is also why a visit carries no module key of its own.
 */
import { CalendarClock, Plus } from "lucide-react";
import { Fragment, useState } from "react";

import { SinceLastVisit } from "@/components/day/since-last-visit";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ListHeading } from "@/components/ui/list-row";
import { usePageAdd } from "@/components/layout/page-add";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { Skeleton } from "@/components/ui/skeleton";
import { useDeepLinkedRecord } from "@/hooks/use-deep-linked-record";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { useEncounters, type Encounter } from "@/hooks/use-encounters";
import { apiGet } from "@/lib/api/api-fetch";
import { useTranslations } from "@/lib/i18n/context";
import type { TreatmentSeries } from "@/hooks/use-treatment-series";
import { EncounterSheet } from "./encounter-sheet";
import { TreatmentSeriesSection } from "./treatment-series-section";
import { VisitCard } from "./visit-card";

/** One visit by id, for a link to a visit older than the list reads. */
function fetchVisit(id: string): Promise<Encounter | null> {
  return apiGet<Encounter>(`/api/encounters/${encodeURIComponent(id)}`).catch(
    () => null,
  );
}

export function VisitsSection({ enabled = true }: { enabled?: boolean }) {
  const { t } = useTranslations();
  const { canWriteDomain, canManageDomain } = useRecordCapabilities();
  // `POST /api/encounters` answers at WRITE under the profile section; the
  // edit and the delete behind the row are both MANAGE. Only the add was
  // asked, so every row stayed tappable into a sheet whose Save and Delete
  // the server refuses.
  const canAddVisit = canWriteDomain("profile");
  const canManageVisits = canManageDomain("profile");
  const list = useEncounters(enabled);

  // `null` closed, `"new"` create, a row edits it.
  const [editing, setEditing] = useState<Encounter | "new" | null>(null);
  const [session, setSession] = useState(0);
  // The series a new visit is the next session of.
  const [sessionOf, setSessionOf] = useState<TreatmentSeries | null>(null);
  const openSheet = (target: Encounter | "new", of?: TreatmentSeries) => {
    setSessionOf(of ?? null);
    setEditing(target);
    setSession((n) => n + 1);
  };

  // The page's "Add" opens a new visit (`page-add.tsx`).
  usePageAdd("visit", () => openSheet("new"));

  const upcoming = list.data?.upcoming ?? [];
  const past = list.data?.past ?? [];

  // `?visit=<id>` — a document's link chip names the visit it is filed
  // against. Scroll to it, and open it for someone who may edit it.
  useDeepLinkedRecord({
    param: "visit",
    records: list.data ? [...upcoming, ...past] : undefined,
    anchorAttribute: "data-encounter-id",
    open: canManageVisits ? openSheet : undefined,
    // The list reads the newest hundred of each arm; a search hit can name an
    // older visit, which is read on its own.
    resolve: fetchVisit,
  });
  const empty = upcoming.length === 0 && past.length === 0;
  // The next booked visit carries the window before it, resolved by the
  // server (`EncounterDTO.preparation`): which earlier visit it starts at and
  // why. Never picked here from the past list, which would be the last visit
  // of any kind — the rule the server replaced.
  const prepared = upcoming.find((encounter) => encounter.preparation);

  // The empty state's one action; with visits on the page, the page header's
  // "Add" is the way in.
  const addButton = canAddVisit ? (
    <Button
      type="button"
      data-slot="visits-add"
      onClick={() => openSheet("new")}
    >
      <Plus className="size-4" aria-hidden />
      {t("encounters.add")}
    </Button>
  ) : null;

  return (
    <section aria-label={t("encounters.sectionTitle")} className="space-y-4">
      <TreatmentSeriesSection
        enabled={enabled}
        canAdd={canAddVisit}
        canManage={canManageVisits}
        onAddSession={(series) => openSheet("new", series)}
        onOpenSession={openSheet}
      />

      {list.isError ? (
        <QueryErrorCard
          error={list.error}
          title={t("encounters.loadError")}
          onRetry={() => void list.refetch()}
        />
      ) : list.isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-20 w-full rounded-xl" />
          ))}
        </div>
      ) : empty ? (
        <EmptyState
          icon={<CalendarClock className="size-6" aria-hidden />}
          title={t("encounters.emptyTitle")}
          action={addButton ?? undefined}
        />
      ) : (
        <div className="space-y-6">
          {upcoming.length > 0 ? (
            <div className="space-y-2" data-slot="visits-upcoming">
              <ListHeading
                title={t("encounters.upcomingHeading")}
                count={upcoming.length}
                className="mb-1"
              />
              {upcoming.map((encounter) => (
                <Fragment key={encounter.id}>
                  <VisitCard
                    encounter={encounter}
                    onOpen={canManageVisits ? openSheet : undefined}
                  />
                  {/* v1.42 — the next booked appointment carries what
                      happened in the window before it, each date opening its
                      day. The component draws its own card, and none when it
                      has nothing to list. */}
                  {encounter.id === prepared?.id && prepared.preparation ? (
                    <SinceLastVisit
                      next={encounter}
                      preparation={prepared.preparation}
                    />
                  ) : null}
                </Fragment>
              ))}
            </div>
          ) : null}

          {past.length > 0 ? (
            <div className="space-y-2" data-slot="visits-past">
              <ListHeading
                title={t("encounters.pastHeading")}
                count={past.length}
                className="mb-1"
              />
              {past.map((encounter) => (
                <VisitCard
                  key={encounter.id}
                  encounter={encounter}
                  onOpen={canManageVisits ? openSheet : undefined}
                />
              ))}
            </div>
          ) : null}
        </div>
      )}

      {/* `key` changes on every open, so the sheet remounts with a fresh draft
          instead of copying props into state from an effect. It stays mounted
          while closing, which is what keeps the exit animation. */}
      <EncounterSheet
        key={session}
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        encounter={editing === "new" ? null : editing}
        series={editing === "new" ? sessionOf : null}
      />
    </section>
  );
}
