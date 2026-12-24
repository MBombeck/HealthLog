"use client";

import { useState } from "react";
import { CalendarDays, CalendarX, RotateCcw } from "lucide-react";

import { TileHeader } from "@/components/insights/tile-header";
import { ValueRow, type ValueRowItem } from "@/components/insights/value-row";
import { ActionMenu } from "@/components/ui/action-menu";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import { Progress } from "@/components/ui/progress";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { bpWeekReferenceLine } from "@/lib/bp-home-week/report-lines";
import type {
  BpHomeWeekView,
  BpWeekMean,
  BpWeekSlotState,
} from "@/lib/bp-home-week/rule";
import { showErrorToast } from "@/lib/errors/error-toast";
import { localizedApiError } from "@/lib/api/localized-error";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import {
  useBpHomeWeek,
  useBpHomeWeekMutations,
} from "@/lib/queries/use-bp-home-week";

import { BpHomeWeekSheet } from "./bp-home-week-sheet";

const SLOT_KEYS: Record<BpWeekSlotState, string> = {
  upcoming: "insights.bpHomeWeek.slot.upcoming",
  open: "insights.bpHomeWeek.slot.open",
  one: "insights.bpHomeWeek.slot.one",
  complete: "insights.bpHomeWeek.slot.complete",
  missed: "insights.bpHomeWeek.slot.missed",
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
        <ListGroup data-slot="bp-home-week-offer">
          <ListItem
            icon={<CalendarDays className="size-5" aria-hidden />}
            title={t("insights.bpHomeWeek.title")}
            meta={t("insights.bpHomeWeek.startMeta")}
            onSelect={() => setStarting(true)}
          />
        </ListGroup>
      )}
      {/* Mounted per opening, so a sheet never opens on the last answers. */}
      {starting ? <BpHomeWeekSheet open onOpenChange={setStarting} /> : null}
    </>
  );
}

function WeekCard({
  week,
  onStartAgain,
  canCancel,
}: {
  week: BpHomeWeekView;
  onStartAgain?: () => void;
  canCancel: boolean;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const { cancel } = useBpHomeWeekMutations();
  const [ending, setEnding] = useState(false);
  const active = week.status === "active";
  const { countedReadings: count, plannedReadings: planned } = week.progress;
  const { summary } = week;

  const day = (key: string) => fmt.date(`${key}T12:00:00.000Z`);
  const when = !active
    ? t("treatmentSeries.period", {
        from: day(week.startDay),
        to: day(week.endDay),
      })
    : week.dayIndexToday
      ? t("insights.bpHomeWeek.dayOf", {
          day: week.dayIndexToday,
          days: week.plannedDays,
        })
      : t("insights.bpHomeWeek.startsOn", { date: day(week.startDay) });

  const items = (
    [
      ["morning", t("insights.bpTimeOfDay.part.morning"), summary.morning],
      ["evening", t("insights.bpTimeOfDay.part.evening"), summary.evening],
      ["overall", t("insights.bpHomeWeek.overall"), summary.overall],
    ] satisfies Array<[string, string, BpWeekMean]>
  ).flatMap<ValueRowItem>(([key, label, mean]) =>
    mean.systolic === undefined || mean.diastolic === undefined
      ? []
      : [
          {
            key,
            label,
            value: `${fmt.integer(mean.systolic)}/${fmt.integer(mean.diastolic)}`,
            unit: "mmHg",
          },
        ],
  );
  const today = week.dayIndexToday
    ? week.days[week.dayIndexToday - 1]
    : undefined;
  const readings = t("insights.bpHomeWeek.readingsOf", { count, planned });
  const reference = bpWeekReferenceLine(t, summary);
  const enough = summary.overall.systolic !== undefined;

  const end = () =>
    cancel.mutate(week.id, {
      onError: (err) =>
        showErrorToast(localizedApiError(err, t, "common.error"), {
          cause: err,
        }),
    });

  return (
    <Card data-slot="bp-home-week" data-status={week.status} density="compact">
      <CardHeader>
        <TileHeader
          icon={CalendarDays}
          title={t("insights.bpHomeWeek.title")}
          titleAs="h2"
          right={
            <span className="flex items-center gap-1">
              <span className="text-muted-foreground text-xs tabular-nums">
                {when}
              </span>
              {active && canCancel ? (
                <ActionMenu quiet slot="bp-home-week-more">
                  <DropdownMenuItem onClick={() => setEnding(true)}>
                    <CalendarX className="mr-2 size-4" aria-hidden />
                    {t("insights.bpHomeWeek.end")}
                  </DropdownMenuItem>
                </ActionMenu>
              ) : !active && onStartAgain ? (
                <ActionMenu quiet slot="bp-home-week-more">
                  <DropdownMenuItem onClick={onStartAgain}>
                    <RotateCcw className="mr-2 size-4" aria-hidden />
                    {t("insights.bpHomeWeek.again")}
                  </DropdownMenuItem>
                </ActionMenu>
              ) : null}
            </span>
          }
        />
      </CardHeader>
      <CardContent className="space-y-3">
        {items.length > 0 ? (
          <ValueRow items={items} slot="bp-home-week-means" />
        ) : null}
        {/* Said while a part or the whole still lacks its average. */}
        {enough ? null : (
          <p className="text-sm" data-slot="bp-home-week-not-enough">
            {t("insights.bpHomeWeek.notEnough")}
          </p>
        )}
        <div className="flex items-center gap-3">
          <span
            className="text-foreground shrink-0 text-sm tabular-nums"
            data-slot="bp-home-week-progress"
          >
            {readings}
          </span>
          <Progress
            value={Math.round((count / planned) * 100)}
            aria-label={readings}
          />
        </div>
        {today ? (
          <p className="text-sm" data-slot="bp-home-week-today">
            {t("insights.bpHomeWeek.today", {
              morning: t(SLOT_KEYS[today.morning.state]),
              evening: t(SLOT_KEYS[today.evening.state]),
            })}
          </p>
        ) : null}
        {reference ? (
          <p
            className="text-muted-foreground text-xs"
            data-slot="bp-home-week-reference"
          >
            {reference}
          </p>
        ) : null}
      </CardContent>
      <ConfirmDialog
        open={ending}
        onOpenChange={setEnding}
        title={t("insights.bpHomeWeek.endTitle")}
        body={t("insights.bpHomeWeek.endBody")}
        confirmLabel={t("insights.bpHomeWeek.end")}
        onConfirm={end}
      />
    </Card>
  );
}
