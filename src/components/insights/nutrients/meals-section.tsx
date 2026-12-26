"use client";

import { useMemo } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Utensils } from "lucide-react";

import { ListGroup, ListItem } from "@/components/ui/list-row";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { RowValue } from "@/components/ui/row-value";
import { SectionHeading } from "@/components/ui/section-heading";
import { Skeleton } from "@/components/ui/skeleton";
import { apiGet } from "@/lib/api/api-fetch";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import type { MealEntryDTO } from "@/lib/nutrition/meals/shared";
import { queryKeys } from "@/lib/query-keys";
import { userDayKey } from "@/lib/tz/format";
import { MealSheet } from "./meal-sheet";
import { mealMeta, mealTitle } from "./meal-format";

/** The window the list shows. */
export const MEAL_LIST_DAYS = 7;

/**
 * The meals of the last week. The page reads it too, to tell a record with
 * meals but no day totals from an empty one; both share the cache entry.
 */
export function useRecentMeals(enabled = true) {
  return useQuery({
    queryKey: queryKeys.meals(MEAL_LIST_DAYS),
    queryFn: () => {
      const to = new Date();
      const from = new Date(to.getTime() - MEAL_LIST_DAYS * 86_400_000);
      const q = new URLSearchParams({
        from: from.toISOString(),
        to: to.toISOString(),
      });
      return apiGet<{ meals: MealEntryDTO[] }>(`/api/nutrition/meals?${q}`);
    },
    enabled,
  });
}

/**
 * The meals of the last week on `/insights/nutrients` (#1116), under the day
 * totals: one group per day, newest day first, a row per meal with its time,
 * its name (or meal type) and energy and protein on one line. A row opens the
 * meal's sheet, which carries its nutrients and the after-meal view; the day
 * view links here with `?meal=<id>`.
 *
 * Meals are a detail layer. The cards above keep reading the day totals, and
 * nothing here adds meals up. Without meals in the window the section is not
 * drawn: most food trackers write day totals only.
 */
export function MealsSection({ timeZone }: { timeZone: string }) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const openId = params.get("meal");

  const meals = useRecentMeals();

  const days = useMemo(() => {
    const byDay = new Map<string, MealEntryDTO[]>();
    for (const meal of meals.data?.meals ?? []) {
      const key = userDayKey(new Date(meal.occurredAt), timeZone);
      const list = byDay.get(key) ?? [];
      list.push(meal);
      byDay.set(key, list);
    }
    return [...byDay.entries()].sort(([a], [b]) => b.localeCompare(a));
  }, [meals.data, timeZone]);

  const open = (id: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (id) next.set("meal", id);
    else next.delete("meal");
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  };

  if (meals.isError) {
    return (
      <section className="space-y-3" data-slot="nutrients-meals">
        <SectionHeading icon={Utensils} title={t("nutrients.meals.title")} />
        <QueryErrorRow
          error={meals.error}
          message={t("nutrients.meals.loadError")}
          onRetry={() => void meals.refetch()}
        />
      </section>
    );
  }
  if (meals.isLoading) {
    return <Skeleton className="h-32 w-full rounded-xl" />;
  }
  // The sheet loads its meal itself, so a day view link to an older day
  // opens it too.
  if (days.length === 0) {
    return openId ? (
      <MealSheet mealId={openId} onClose={() => open(null)} />
    ) : null;
  }

  return (
    <section className="space-y-3" data-slot="nutrients-meals">
      <SectionHeading icon={Utensils} title={t("nutrients.meals.title")} />
      {days.map(([day, list]) => (
        <div key={day} className="space-y-1.5" data-slot="nutrients-meals-day">
          <h3 className="text-muted-foreground text-xs font-medium">
            {fmt.dateWithWeekdaySmart(`${day}T12:00:00Z`)}
          </h3>
          <ListGroup>
            {list.map((meal) => (
              <ListItem
                key={meal.id}
                data-slot="nutrients-meal-row"
                onSelect={() => open(meal.id)}
                title={mealTitle(meal.name, meal.mealType, t)}
                meta={mealMeta(
                  {
                    named: !!meal.name?.trim(),
                    type: meal.mealType,
                    kcal: meal.nutrients.energy?.amount ?? null,
                    protein: meal.nutrients.protein?.amount ?? null,
                  },
                  t,
                  fmt.integer,
                )}
                trailing={
                  <RowValue className="tabular-nums">
                    {fmt.time(meal.occurredAt)}
                  </RowValue>
                }
              />
            ))}
          </ListGroup>
        </div>
      ))}
      {openId ? <MealSheet mealId={openId} onClose={() => open(null)} /> : null}
    </section>
  );
}
