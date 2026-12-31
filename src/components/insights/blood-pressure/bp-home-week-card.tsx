"use client";

import { useState } from "react";
import { CalendarDays, CalendarX, RotateCcw } from "lucide-react";

import { TileHeader } from "@/components/insights/tile-header";
import { ValueRow, type ValueRowItem } from "@/components/insights/value-row";
import { onDemand, OnDemandPart } from "@/components/layout/on-demand";
import { SheetLoading } from "@/components/layout/sheet-loading";
import { ActionMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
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

// Asked for once the start is pressed or focused, not with the page.
const startSheet = onDemand(() =>
  import("./bp-home-week-sheet").then((m) => m.BpHomeWeekSheet),
);
// The same for the question before a week is ended.
const endDialog = onDemand(() =>
  import("@/components/ui/confirm-button").then((m) => m.ConfirmDialog),
);
const asksForSheet = {
  onPointerDown: startSheet.preload,
  onFocus: startSheet.preload,
};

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

  const when = !active
    ? fmt.dateRangeShortSmartCalendar(week.startDay, week.endDay)
    : week.dayIndexToday
      ? t("insights.bpHomeWeek.dayOf", {
          day: week.dayIndexToday,
          days: week.plannedDays,
        })
      : t("insights.bpHomeWeek.startsOn", {
          date: fmt.dateShortSmartCalendar(week.startDay),
        });

  const notEnough = t("insights.bpHomeWeek.notEnough");
  const means: Array<[string, string, BpWeekMean]> = [
    ["morning", t("insights.bpTimeOfDay.part.morning"), summary.morning],
    ["evening", t("insights.bpTimeOfDay.part.evening"), summary.evening],
    ["overall", t("insights.bpHomeWeek.overall"), summary.overall],
  ];
  const anyMean = means.some(([, , mean]) => mean.systolic !== undefined);
  // Beside an average that is there, the ones still missing show a dash.
  const items = means.map<ValueRowItem>(([key, label, mean]) =>
    mean.systolic === undefined || mean.diastolic === undefined
      ? { key, label, value: "—", title: notEnough }
      : {
          key,
          label,
          value: `${fmt.integer(mean.systolic)}/${fmt.integer(mean.diastolic)}`,
          unit: "mmHg",
        },
  );
  const today = week.dayIndexToday
    ? week.days[week.dayIndexToday - 1]
    : undefined;
  const readings = t("insights.bpHomeWeek.readingsOf", { count, planned });
  const reference = bpWeekReferenceLine(t, summary);

  const menu =
    active && canCancel
      ? {
          icon: CalendarX,
          label: t("insights.bpHomeWeek.end"),
          preload: endDialog.preload,
          onClick: () => setEnding(true),
        }
      : !active && onStartAgain
        ? {
            icon: RotateCcw,
            label: t("insights.bpHomeWeek.again"),
            preload: startSheet.preload,
            onClick: onStartAgain,
          }
        : null;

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
              {menu ? (
                // The touch target reaches past the title row instead of
                // stretching it, and the glyph ends on the card's text edge.
                <span className="-my-3 -mr-3.5 sm:-mr-2.5">
                  <ActionMenu quiet slot="bp-home-week-more">
                    <DropdownMenuItem
                      onFocus={menu.preload}
                      onClick={menu.onClick}
                    >
                      <menu.icon className="mr-2 size-4" aria-hidden />
                      {menu.label}
                    </DropdownMenuItem>
                  </ActionMenu>
                </span>
              ) : null}
            </span>
          }
        />
      </CardHeader>
      <CardContent className="space-y-3">
        {anyMean ? (
          <ValueRow items={items} slot="bp-home-week-means" />
        ) : active ? null : (
          // While the week runs, the count below says it.
          <p className="text-sm" data-slot="bp-home-week-not-enough">
            {notEnough}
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
      <OnDemandPart
        part={endDialog}
        wanted={ending}
        props={{
          open: ending,
          onOpenChange: setEnding,
          title: t("insights.bpHomeWeek.endTitle"),
          body: t("insights.bpHomeWeek.endBody"),
          confirmLabel: t("insights.bpHomeWeek.end"),
          onConfirm: end,
        }}
        loading={null}
        onFailed={() => setEnding(false)}
      />
    </Card>
  );
}
