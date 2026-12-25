"use client";

import { TOASTS_ERROR } from "@/lib/api/mutation-feedback";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ConfirmButton } from "@/components/ui/confirm-button";
import {
  holdsOwnerRights,
  useRecordCapabilities,
} from "@/hooks/use-record-capabilities";
import { EmptyState } from "@/components/ui/empty-state";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { RowValue } from "@/components/ui/row-value";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { apiDelete, apiGet } from "@/lib/api/api-fetch";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { NUTRIENT_CODES, nutrientCodesInGroup } from "@/lib/nutrients/catalog";
import { formatNutrientAmount } from "@/lib/nutrients/format-amount";
import {
  MEAL_AFTER_DEFAULT_HOURS,
  MEAL_AFTER_HOURS,
  type MealEntryDTO,
} from "@/lib/nutrition/meals/shared";
import { queryKeys } from "@/lib/query-keys";
import { mealTitle } from "./meal-format";
import { nutrientUnitLabel } from "./unit-label";

interface WindowStat {
  mean: number | null;
  max: number | null;
  count: number;
}

interface Series {
  unit: string;
  before: WindowStat;
  after: WindowStat;
}

interface MealAfterView {
  meal: MealEntryDTO;
  hours: number;
  heartRate: Series | null;
  glucose: Series | null;
  symptoms: Array<{
    id: string;
    name: string;
    at: string;
    severity: number | null;
  }>;
}

/** Energy and the macros first, as a food label reads; the rest in catalog order. */
const MACRO_CODES = nutrientCodesInGroup("energy_macro");
const MEAL_NUTRIENT_ORDER = [
  ...MACRO_CODES,
  ...NUTRIENT_CODES.filter((code) => !MACRO_CODES.includes(code)),
];

type Hours = `${(typeof MEAL_AFTER_HOURS)[number]}`;

/**
 * One meal (#1116): what it held, and what was measured after it.
 *
 * The after-meal view sets the readings in a window after the meal's start
 * (1, 2, 3 or 6 hours, 3 by default) beside the 30 minutes before it: heart
 * rate and glucose as the mean after with the peak and the value before on
 * the meta line, and the symptoms logged in the window. Computed on the
 * server, read as served. It describes what came after a meal and never
 * says why.
 */
export function MealSheet({
  mealId,
  onClose,
}: {
  mealId: string;
  onClose: () => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const queryClient = useQueryClient();
  const ownRecord = holdsOwnerRights(useRecordCapabilities());
  const [hours, setHours] = useState<Hours>(
    String(MEAL_AFTER_DEFAULT_HOURS) as Hours,
  );

  const view = useQuery({
    queryKey: queryKeys.mealAfter(mealId, Number(hours)),
    queryFn: () =>
      apiGet<MealAfterView>(
        `/api/nutrition/meals/${encodeURIComponent(mealId)}/after?hours=${hours}`,
      ),
    placeholderData: (previous) => previous,
  });

  const remove = useMutation({
    meta: TOASTS_ERROR,
    mutationFn: () =>
      apiDelete(`/api/nutrition/meals/${encodeURIComponent(mealId)}`),
    onSuccess: async () => {
      // The list and the day view both show the meal.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.nutrientsRoot() }),
        queryClient.invalidateQueries({ queryKey: queryKeys.dayRoot() }),
      ]);
      onClose();
    },
  });

  const meal = view.data?.meal ?? null;
  const title = meal
    ? mealTitle(meal.name, meal.mealType, t)
    : t("nutrients.meals.type.unknown");

  const amount = (value: number, unit: string) =>
    `${formatNutrientAmount(fmt, value, unit)} ${nutrientUnitLabel(unit, t)}`;

  const seriesRow = (label: string, series: Series | null, slot: string) => {
    if (!series || series.after.mean === null) return null;
    const meta = [
      series.after.max !== null
        ? t("nutrients.meals.after.peak", {
            value: fmt.number(series.after.max),
          })
        : null,
      series.before.mean !== null
        ? t("nutrients.meals.after.before", {
            value: fmt.number(series.before.mean),
          })
        : null,
    ]
      .filter(Boolean)
      .join(", ");
    return (
      <ListItem
        data-slot={slot}
        title={label}
        meta={meta || undefined}
        trailing={
          <RowValue className="tabular-nums">
            {`${fmt.number(series.after.mean)} ${series.unit}`}
          </RowValue>
        }
      />
    );
  };

  const nutrientRows = meal
    ? MEAL_NUTRIENT_ORDER.filter((code) => meal.nutrients[code]).map((code) => {
        const n = meal.nutrients[code]!;
        return (
          <ListItem
            key={code}
            data-slot="meal-nutrient-row"
            title={t(`nutrients.names.${code}`)}
            trailing={
              <RowValue className="tabular-nums">
                {amount(n.amount, n.unit)}
              </RowValue>
            }
          />
        );
      })
    : [];

  const afterRows = view.data
    ? [
        seriesRow(
          t("nutrients.meals.after.heartRate"),
          view.data.heartRate,
          "meal-after-heart-rate",
        ),
        seriesRow(
          t("nutrients.meals.after.glucose"),
          view.data.glucose,
          "meal-after-glucose",
        ),
        ...view.data.symptoms.map((s) => (
          <ListItem
            key={s.id}
            data-slot="meal-after-symptom"
            title={s.name}
            meta={
              s.severity !== null
                ? t("symptoms.intensityPill", { value: s.severity })
                : undefined
            }
            trailing={
              <RowValue className="tabular-nums">{fmt.time(s.at)}</RowValue>
            }
          />
        )),
      ].filter(Boolean)
    : [];

  return (
    <ResponsiveSheet
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      note={meal ? fmt.dateTime(meal.occurredAt) : undefined}
      footer={
        // The delete route is the owner's only; a delegate reads.
        meal && ownRecord ? (
          <ConfirmButton
            label={t("nutrients.meals.delete")}
            title={t("nutrients.meals.deleteTitle")}
            body={t("nutrients.meals.deleteBody")}
            confirmLabel={t("nutrients.meals.delete")}
            onConfirm={() => remove.mutate()}
            pending={remove.isPending}
            destructive
            slot="meal-delete"
          />
        ) : undefined
      }
    >
      <div className="space-y-5" data-slot="meal-sheet">
        {view.isError ? (
          <QueryErrorRow
            error={view.error}
            message={t("nutrients.meals.loadError")}
            onRetry={() => void view.refetch()}
          />
        ) : !view.data ? (
          <Skeleton className="h-40 w-full rounded-xl" />
        ) : (
          <>
            {nutrientRows.length > 0 ? (
              <ListGroup data-slot="meal-nutrients">{nutrientRows}</ListGroup>
            ) : null}
            <section className="space-y-2" data-slot="meal-after">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-medium">
                  {t("nutrients.meals.after.title")}
                </h3>
                <Segmented
                  size="sm"
                  label={t("nutrients.meals.after.windowLabel")}
                  slot="meal-after-window"
                  value={hours}
                  onChange={setHours}
                  options={MEAL_AFTER_HOURS.map((h) => ({
                    value: String(h) as Hours,
                    label: t("nutrients.meals.after.hours", { count: h }),
                  }))}
                />
              </div>
              {afterRows.length > 0 ? (
                <ListGroup data-slot="meal-after-rows">{afterRows}</ListGroup>
              ) : (
                <EmptyState
                  variant="plain"
                  title={t("nutrients.meals.after.nothing")}
                />
              )}
            </section>
          </>
        )}
      </div>
    </ResponsiveSheet>
  );
}
