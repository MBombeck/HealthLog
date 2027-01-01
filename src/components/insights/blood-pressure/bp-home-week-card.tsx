"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { CalendarDays } from "lucide-react";

import { TileHeader } from "@/components/insights/tile-header";
import { onDemand, OnDemandPart } from "@/components/layout/on-demand";
import { SheetLoading } from "@/components/layout/sheet-loading";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { useTranslations } from "@/lib/i18n/context";
import { useBpHomeWeek } from "@/lib/queries/use-bp-home-week";

// Most people have no week, so its card loads with the first one there is.
const WeekCard = dynamic(() =>
  import("./bp-home-week-progress-card").then((m) => m.BpHomeWeekProgressCard),
);

// Asked for once the start is pressed or focused, not with the page.
const startSheet = onDemand(() =>
  import("./bp-home-week-sheet").then((m) => m.BpHomeWeekSheet),
);
const asksForSheet = {
  onPointerDown: startSheet.preload,
  onFocus: startSheet.preload,
};

/**
 * The guided blood pressure week on the blood pressure page: one row that
 * starts it, then a card with its progress and, once enough readings count,
 * its means. Every number and state is the server's
 * (`/api/measurements/blood-pressure/home-week`); too few readings is said,
 * never averaged. The comparison value stands beside the means and nothing
 * here judges them.
 */
export function BpHomeWeekCard() {
  const { t } = useTranslations();
  const query = useBpHomeWeek();
  const { canManageDomain } = useRecordCapabilities();
  const canManage = canManageDomain("measurements");
  const [starting, setStarting] = useState(false);

  if (query.isError) {
    return (
      <QueryErrorRow
        error={query.error}
        message={t("insights.bpHomeWeek.error")}
        onRetry={() => void query.refetch()}
      />
    );
  }
  if (!query.data) return null;
  const { week } = query.data;
  if (!week && !canManage) return null;

  return (
    <>
      {week ? (
        <WeekCard
          week={week}
          onStartAgain={canManage ? () => setStarting(true) : undefined}
          canCancel={canManage}
        />
      ) : (
        <Card data-slot="bp-home-week-offer" density="compact">
          <CardHeader>
            <TileHeader
              icon={CalendarDays}
              title={t("insights.bpHomeWeek.title")}
              titleAs="h2"
              right={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  {...asksForSheet}
                  onClick={() => setStarting(true)}
                >
                  {t("daily.action.start")}
                </Button>
              }
            />
          </CardHeader>
          <CardContent>
            <p className="text-sm">{t("insights.bpHomeWeek.startMeta")}</p>
          </CardContent>
        </Card>
      )}
      {/* Mounted per opening, so a sheet never opens on the last answers. */}
      {starting ? (
        <OnDemandPart
          part={startSheet}
          props={{ open: true, onOpenChange: setStarting }}
          loading={<SheetLoading onCancel={() => setStarting(false)} />}
          onFailed={() => setStarting(false)}
        />
      ) : null}
    </>
  );
}
