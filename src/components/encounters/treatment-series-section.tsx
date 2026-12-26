"use client";

/**
 * The treatment series, above the visits they are made of (Care, Visits tab).
 *
 * A series can exist before its first session is booked, so this block stands
 * outside the visit list's own loading and empty states. It owns the series
 * read, its sheet and the `?series=<id>` link. Without a series it shows
 * nothing, not even its heading; a new one starts from the page's "Add"; the visit form stays with the
 * visits section, which this block asks to open for a new or an existing
 * session.
 */
import { useState } from "react";

import { usePageAdd } from "@/components/layout/page-add";
import { ListCapNotice } from "@/components/ui/list-cap-notice";
import { ListHeading } from "@/components/ui/list-row";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { useDeepLinkedRecord } from "@/hooks/use-deep-linked-record";
import type { Encounter } from "@/hooks/use-encounters";
import {
  useTreatmentSeriesList,
  type TreatmentSeries,
} from "@/hooks/use-treatment-series";
import { apiGet } from "@/lib/api/api-fetch";
import { useTranslations } from "@/lib/i18n/context";

import { TreatmentSeriesCard } from "./treatment-series-card";
import { TreatmentSeriesSheet } from "./treatment-series-sheet";

/** One series by id, for a link to a series the list does not hold. */
function fetchSeries(id: string): Promise<TreatmentSeries | null> {
  return apiGet<TreatmentSeries>(
    `/api/treatment-series/${encodeURIComponent(id)}`,
  ).catch(() => null);
}

export function TreatmentSeriesSection({
  enabled,
  canAdd,
  canManage,
  onAddSession,
  onOpenSession,
}: {
  enabled: boolean;
  /** `POST` is WRITE under the profile section, edit and delete MANAGE. */
  canAdd: boolean;
  canManage: boolean;
  onAddSession: (series: TreatmentSeries) => void;
  onOpenSession: (visit: Encounter) => void;
}) {
  const { t } = useTranslations();
  const list = useTreatmentSeriesList(enabled);
  const series = list.data?.series ?? [];

  // `null` closed, `"new"` create, a row opens it.
  const [open, setOpen] = useState<TreatmentSeries | "new" | null>(null);
  const [session, setSession] = useState(0);
  const openSheet = (target: TreatmentSeries | "new") => {
    setOpen(target);
    setSession((n) => n + 1);
  };
  useDeepLinkedRecord({
    param: "series",
    records: list.data?.series,
    anchorAttribute: "data-series-id",
    open: canManage ? openSheet : undefined,
    resolve: fetchSeries,
  });

  usePageAdd("series", () => openSheet("new"));

  return (
    <>
      {list.isError ? (
        <QueryErrorRow error={list.error} onRetry={() => void list.refetch()} />
      ) : null}
      {series.length > 0 ? (
        <div className="space-y-2" data-slot="treatment-series-list">
          <ListHeading
            title={t("treatmentSeries.heading")}
            count={series.length}
            className="mb-1"
          />
          {series.map((row) => (
            <TreatmentSeriesCard
              key={row.id}
              series={row}
              onOpen={canManage ? openSheet : undefined}
            />
          ))}
          <ListCapNotice cap={list.data?.cap} />
        </div>
      ) : null}

      {/* Remounted on every open (`key`), so the draft starts fresh. */}
      <TreatmentSeriesSheet
        key={session}
        open={open !== null}
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
        series={open === "new" ? null : open}
        onAddSession={
          canAdd
            ? (row) => {
                setOpen(null);
                onAddSession(row);
              }
            : undefined
        }
        onOpenSession={
          canManage
            ? (visit) => {
                setOpen(null);
                onOpenSession(visit);
              }
            : undefined
        }
      />
    </>
  );
}
