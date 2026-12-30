"use client";

/**
 * The overview's plan, one list: period, reminder, supply, the person's note and the leaflet, with "Edit"
 * opening the wizard. How it is taken is the header's line, not a row here.
 *
 * A medication mirrored from Apple Health arrives without its schedule,
 * because HealthKit does not share it with other apps. Its plan card opens
 * with one row that says so and adds the schedule, since without one there is
 * no adherence to measure (#1865).
 */

import { effectiveGraceMinutes } from "@/lib/medications/scheduling/grace";
import { useQuery } from "@tanstack/react-query";
import { Clock } from "lucide-react";

import { TileHeader } from "@/components/insights/tile-header";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { InlineAction } from "@/components/ui/inline-action";
import { ListItem } from "@/components/ui/list-row";
import { RowValue } from "@/components/ui/row-value";
import { MedicationLeafletRow } from "@/components/medications/detail/medication-leaflet-section";
import type { MedicationDetailSnapshot } from "@/components/medications/detail/medication-detail-tabs";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { apiGet } from "@/lib/api/api-fetch";
import { formatDate as formatCalendarDate } from "@/lib/date-format";
import { useDateFormatPreference, useTranslations } from "@/lib/i18n/context";
import type { SupplySummary } from "@/lib/medications/inventory/summary";
import { estimateRunwayDays } from "@/lib/medications/supply-runway";
import { queryKeys } from "@/lib/query-keys";

/** A plan row reaches the card's edges, like a list group's rows. */
const PLAN_ROW = "-mx-4 md:-mx-6 md:[&>div]:px-6";

interface PlanRow {
  key: string;
  label: string;
  value: string;
  /** In the warning colour: a notice that stands. */
  warn?: boolean;
}

/** The supply as a count of packs, where no figure can be given. */
function packsRow(
  items: ReadonlyArray<{ state: string }>,
  t: ReturnType<typeof useTranslations>["t"],
): PlanRow {
  return {
    key: "supply",
    label: t("medications.detail.uebersicht.supplyLabel"),
    value: t("medications.detail.bestand.summaryPacks", {
      count: items.filter(
        (item) => item.state === "ACTIVE" || item.state === "IN_USE",
      ).length,
    }),
  };
}

export function PlanCard({
  medication,
  recordOnly,
  asNeeded,
  onEdit,
}: {
  medication: MedicationDetailSnapshot;
  recordOnly: boolean;
  asNeeded: boolean;
  onEdit?: () => void;
}) {
  const { t, locale } = useTranslations();
  const dateFormatPref = useDateFormatPreference();
  const { canManageDomain } = useRecordCapabilities();
  const id = medication.id;

  // The supply tab's read and cache cell; the row shows once items exist.
  const { data: inventory } = useQuery({
    queryKey: queryKeys.medicationInventory(id),
    queryFn: () =>
      apiGet<{
        items: Array<{ state: string }>;
        summary?: SupplySummary | null;
      } | null>(`/api/medications/${id}/inventory`),
    enabled: canManageDomain("medications"),
    staleTime: 30_000,
  });
  const hasSupply =
    Array.isArray(inventory?.items) && inventory.items.length > 0;
  const summary = inventory?.summary;
  // The server's slot-aware runway; the estimate only for an older payload
  // that does not carry one.
  const runway =
    medication.runwayDays !== undefined
      ? medication.runwayDays
      : estimateRunwayDays(summary?.dosesRemaining ?? 0, medication.schedules);

  const calendar = (iso: string) =>
    formatCalendarDate(new Date(iso), dateFormatPref, locale);
  const period = medication.startsOn
    ? medication.endsOn
      ? t("medications.detail.overview.plan.range", {
          start: calendar(medication.startsOn),
          end: calendar(medication.endsOn),
        })
      : t("medications.detail.overview.plan.since", {
          date: calendar(medication.startsOn),
        })
    : null;
  const primary = medication.schedules[0];
  const grace = effectiveGraceMinutes(
    primary ? { ...primary, timesOfDay: primary.timesOfDay } : {},
  );
  const reminder =
    asNeeded || recordOnly
      ? null
      : medication.autoMarkTaken
        ? // The "Automatic" chip already says it.
          null
        : medication.notificationsEnabled
          ? t("medications.detail.overview.plan.reminderOn", {
              minutes: grace,
            })
          : t("medications.detail.uebersicht.reminderOff");

  // A scheduled medication from Apple Health that has no schedule here.
  const addSchedule =
    onEdit &&
    medication.externalSource === "APPLE_HEALTH" &&
    !asNeeded &&
    !medication.oneShot &&
    medication.schedules.length === 0
      ? onEdit
      : undefined;

  // #2248: the standing notice of the person's own minimum, first in the row
  // so that a phone does not cut it off.
  const short =
    medication.belowMinimumStock === true &&
    medication.minimumStockDoses != null;
  const rows: PlanRow[] = [
    ...(period
      ? [
          {
            key: "period",
            label: t("medications.detail.settingsTab.groups.period"),
            value: period,
          },
        ]
      : []),
    ...(reminder
      ? [
          {
            key: "reminder",
            label: t("medications.detail.uebersicht.reminderLabel"),
            value: reminder,
          },
        ]
      : []),
    ...(hasSupply && summary === null ? [packsRow(inventory.items, t)] : []),
    ...(hasSupply && summary
      ? [
          {
            key: "supply",
            warn: short,
            label: t("medications.detail.uebersicht.supplyLabel"),
            value: [
              short
                ? t("medications.detail.uebersicht.supplyBelowMinimum", {
                    doses: summary.dosesRemaining,
                    minimum: medication.minimumStockDoses!,
                  })
                : t("medications.detail.bestand.summary", {
                    remaining: summary.dosesRemaining,
                    total: summary.dosesTotal,
                  }),
              summary.expiredUnits > 0
                ? t("medications.detail.bestand.expiredSuffix", {
                    units: summary.expiredUnits,
                  })
                : null,
              runway !== null
                ? t("medications.detail.uebersicht.supplyRunway", {
                    days: runway,
                  })
                : null,
            ]
              .filter(Boolean)
              .join(", "),
          },
        ]
      : []),
  ];

  return (
    <Card data-slot="medication-overview-plan">
      <CardHeader>
        <TileHeader
          icon={Clock}
          title={t("medications.detail.overview.plan.title")}
          titleAs="h2"
          right={
            onEdit ? (
              <InlineAction
                onClick={onEdit}
                data-slot="medication-overview-plan-edit"
              >
                {t("common.edit")}
              </InlineAction>
            ) : null
          }
        />
      </CardHeader>
      <CardContent>
        <ul className="divide-border/60 divide-y">
          {addSchedule ? (
            <ListItem
              className={PLAN_ROW}
              data-slot="medication-overview-plan-add-schedule"
              title={t("medications.detail.overview.plan.addSchedule")}
              onSelect={addSchedule}
            />
          ) : null}
          {rows.map((row) => (
            <ListItem
              key={row.key}
              className={PLAN_ROW}
              data-slot={`medication-overview-plan-${row.key}`}
              title={row.label}
              trailing={
                <RowValue title={row.value}>
                  <span className={row.warn ? "text-warning" : undefined}>
                    {row.value}
                  </span>
                </RowValue>
              }
            />
          ))}
          {medication.note ? (
            <ListItem
              className={PLAN_ROW}
              data-slot="medication-overview-plan-note"
              title={t("common.note")}
            >
              <p
                className="px-4 pb-3 text-sm whitespace-pre-line md:px-6"
                data-slot="medication-detail-note"
              >
                {medication.note}
              </p>
            </ListItem>
          ) : null}
          <MedicationLeafletRow medication={medication} className={PLAN_ROW} />
        </ul>
      </CardContent>
    </Card>
  );
}
