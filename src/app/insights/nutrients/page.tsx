"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Coffee, Flame, GlassWater, KeyRound, Leaf, Wine } from "lucide-react";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Hint } from "@/components/ui/hint";
import { NativeSelect } from "@/components/ui/native-select";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import {
  ChartRangeTabs,
  rangeWindowDays,
} from "@/components/charts/chart-range-tabs";
import { SubPageShell } from "@/components/insights/sub-page-shell";
import { EnergyBalanceCard } from "@/components/insights/nutrients/energy-balance-card";
import { EnergySharesSection } from "@/components/insights/nutrients/energy-shares-section";
import { MicronutrientsSection } from "@/components/insights/nutrients/micronutrients-section";
import { NutrientSeriesCard } from "@/components/insights/nutrients/nutrient-series";
import { rangeFromParam } from "@/components/insights/nutrients/range-param";
import {
  MealsSection,
  useRecentMeals,
} from "@/components/insights/nutrients/meals-section";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations, useFormatters } from "@/lib/i18n/context";
import { apiGet } from "@/lib/api/api-fetch";
import type { ChartRangePoints } from "@/lib/dashboard/chart-overlay-prefs";
import {
  nutrientCodesInGroup,
  type NutrientCode,
} from "@/lib/nutrients/catalog";
import { queryKeys } from "@/lib/query-keys";
import type { NutrientIntakeOverview } from "@/components/insights/nutrients/types";

/** Energy and the macros, in catalog order. */
const MACRO_CODES = nutrientCodesInGroup("energy_macro");

/**
 * `nutrient.batch.ingest`'s closed skip-reason codes
 * (`src/app/api/nutrients/batch/route.ts`) mapped to a human sentence —
 * never render the raw code. A reason with no useful action for the
 * account holder says plainly that the entries couldn't be stored rather
 * than inventing advice; `dayInvalid` is the one case with something
 * genuinely worth checking (a clock/time-zone mismatch on the sending
 * side), so it says so.
 */
const LAST_ATTEMPT_REASON_KEYS: Record<string, string> = {
  unit_mismatch: "nutrients.page.lastAttemptReason.unitMismatch",
  value_out_of_range: "nutrients.page.lastAttemptReason.valueOutOfRange",
  day_invalid: "nutrients.page.lastAttemptReason.dayInvalid",
  upsert_failed: "nutrients.page.lastAttemptReason.upsertFailed",
};

function lastAttemptReasonKey(reason: string): string {
  return (
    LAST_ATTEMPT_REASON_KEYS[reason] ??
    "nutrients.page.lastAttemptReason.unknown"
  );
}

/**
 * `/insights/nutrients` — what arrives from the food tracker, over one range
 * for the whole page (7 / 30 / 90 / All in the page head, like the score
 * page's day picker). Custom sub-page (NOT `HealthKitMetricPage` — that
 * scaffold is Measurement-backed; this store is `NutrientIntakeDay`).
 *
 * Cards: water, the macronutrients (a select picks the code), the energy
 * shares, the energy balance, caffeine, alcohol, vitamins and minerals (each
 * row leads to `/insights/nutrients/[code]`), meals. Each shows the range's
 * mean per logged day with one short label, and draws only when the range
 * holds a logged day. Every figure is the server's summary
 * (`period-summary.ts`). Degradation ladder:
 *
 *   - module off → never reaches this page: the shell answers the URL with
 *     the module notice (`ModulePageGate`), like every other module page.
 *     The module STAYS opt-in (2026-07-17 memo — the HealthKit read prompt on
 *     the device is not visible consent to a server / Coach holding a
 *     supplement pattern).
 *   - module on, the overview read failed → a `QueryErrorCard` with a
 *     retry. This branch has to sit ABOVE the empty-state check below:
 *     `overview.data` is `undefined` on a failed read exactly like it is
 *     before the first response lands, so without this the page told a
 *     self-hoster who granted every HealthKit permission "no nutrient
 *     data yet" when the read had actually failed — a guess dressed up
 *     as an honest absence.
 *   - module on, nothing in the whole record (`firstDay` null), AND the server found a
 *     recent sync attempt that landed nothing (`overview.data.lastAttempt`,
 *     from `GET /api/nutrients` — see that route for the AuditLog lookup
 *     and its retention coupling) → an EmptyState naming the attempt and
 *     the reason, not the generic copy. A batch CAN arrive and have every
 *     entry rejected (wrong unit, an implausible amount, a bad date, a
 *     write failure); without this branch that read the same as nothing
 *     ever syncing.
 *   - module on, zero rows, no recorded attempt, a HealthLog Sync phone
 *     paired → the EmptyState with a line that its next sync brings the
 *     meals and water. A measurement token is the Shortcut route; offering
 *     it to someone whose phone already syncs sends them the wrong way.
 *   - module on, zero rows, no recorded attempt → the generic EmptyState
 *     explaining where data comes from (a health-app sync or a manual
 *     water entry) instead of three near-empty cards.
 *   - otherwise → the card spine.
 */
export default function InsightsNutrientsPage() {
  return (
    <Suspense fallback={null}>
      <InsightsNutrientsPageBody />
    </Suspense>
  );
}

function InsightsNutrientsPageBody() {
  const { t } = useTranslations();
  const { user } = useAuth();
  const searchParams = useSearchParams();
  const [range, setRange] = useState<ChartRangePoints>(() =>
    rangeFromParam(searchParams.get("range")),
  );
  const [macro, setMacro] = useState<NutrientCode | null>(null);

  const nutrientsEnabled = user?.modules?.nutrients === true;
  const windowDays = rangeWindowDays(range);

  const overview = useQuery({
    queryKey: queryKeys.nutrientIntake(windowDays),
    queryFn: () =>
      apiGet<NutrientIntakeOverview>(`/api/nutrients?days=${windowDays}`),
    enabled: nutrientsEnabled,
    staleTime: 60_000,
  });

  // Meals count as data: an Android sync sends meals without day totals.
  const meals = useRecentMeals(nutrientsEnabled);

  // A paired HealthLog Sync phone is this account's food source: the empty
  // page points at its next sync, not at minting a measurement token.
  const androidPaired = useQuery({
    queryKey: queryKeys.authDevices(),
    queryFn: () =>
      apiGet<{ devices: Array<{ platform: string }> }>("/api/auth/me/devices"),
    select: (data) => data.devices.some((d) => d.platform === "android"),
    enabled: nutrientsEnabled,
  });

  const rangeTabs = (
    <ChartRangeTabs value={range} onChange={(next) => setRange(next)} />
  );

  if (overview.isError) {
    return (
      <SubPageShell title={t("nutrients.page.title")}>
        <QueryErrorCard
          error={overview.error}
          title={t("nutrients.page.loadError")}
          onRetry={() => void overview.refetch()}
        />
      </SubPageShell>
    );
  }

  // The record's first day, not the range: a quiet week is not an empty
  // record.
  const hasAnyData =
    (overview.data?.firstDay ?? null) !== null ||
    (overview.data?.nutrients.length ?? 0) > 0 ||
    (meals.data?.meals.length ?? 0) > 0;
  if (!overview.isLoading && !meals.isLoading && !hasAnyData) {
    return (
      <NutrientsEmpty
        lastAttempt={overview.data?.lastAttempt ?? null}
        androidPaired={androidPaired.data}
        devicesFailed={androidPaired.isError}
      />
    );
  }

  const rows = overview.data?.nutrients ?? [];
  const logged = new Set(
    rows
      .filter((row) => (row.summary?.loggedDays ?? 0) > 0)
      .map((row) => row.nutrient),
  );
  const macros = MACRO_CODES.filter((code) => logged.has(code));
  const macroCode =
    macro && macros.includes(macro) ? macro : (macros[0] ?? null);

  // Which cards exist depends on the overview (the codes logged in the
  // range), so the spine waits for it and then mounts in one step, each card
  // with its own skeleton, instead of cards popping in between their
  // siblings.
  return (
    <SubPageShell
      title={t("nutrients.page.title")}
      headerAction={
        <div className="hidden md:flex" data-slot="nutrients-range">
          {rangeTabs}
        </div>
      }
    >
      <div
        className="flex justify-center md:hidden"
        data-slot="nutrients-range"
      >
        {rangeTabs}
      </div>
      {overview.isLoading ? null : (
        <>
          {logged.has("water") ? (
            <NutrientSeriesCard
              code="water"
              icon={GlassWater}
              title={t("nutrients.names.water")}
              range={range}
            />
          ) : null}
          {macroCode ? (
            <NutrientSeriesCard
              key={macroCode}
              code={macroCode}
              icon={Flame}
              title={t("nutrients.macros.title")}
              range={range}
              editableTarget
              picker={
                macros.length > 1 ? (
                  <NativeSelect
                    aria-label={t("nutrients.macros.pickLabel")}
                    data-slot="nutrients-macros-pick"
                    className="sm:w-56"
                    value={macroCode}
                    onChange={(event) =>
                      setMacro(event.target.value as NutrientCode)
                    }
                  >
                    {macros.map((code) => (
                      <option key={code} value={code}>
                        {t(`nutrients.names.${code}`)}
                      </option>
                    ))}
                  </NativeSelect>
                ) : undefined
              }
            />
          ) : null}
          <EnergySharesSection shares={overview.data?.energyShares} />
          {logged.has("energy") ? <EnergyBalanceCard range={range} /> : null}
          {logged.has("caffeine") ? (
            <NutrientSeriesCard
              code="caffeine"
              icon={Coffee}
              title={t("nutrients.names.caffeine")}
              range={range}
            />
          ) : null}
          {logged.has("alcohol") ? (
            <NutrientSeriesCard
              code="alcohol"
              icon={Wine}
              title={t("nutrients.names.alcohol")}
              range={range}
            />
          ) : null}
          <MicronutrientsSection rows={rows} range={range} />
          {/* The meals behind the totals (#1116); drawn only when the
              record holds some in the last week. */}
          <Suspense fallback={null}>
            <MealsSection timeZone={user?.timezone ?? "UTC"} />
          </Suspense>
        </>
      )}
    </SubPageShell>
  );
}

/**
 * The page for a record without any nutrient data: the reason the last sync
 * landed nothing, else the next sync of a paired phone, else the token route.
 */
function NutrientsEmpty({
  lastAttempt,
  androidPaired,
  devicesFailed,
}: {
  lastAttempt: { at: string; topReason: string } | null;
  androidPaired: boolean | undefined;
  devicesFailed: boolean;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  return (
    <SubPageShell title={t("nutrients.page.title")}>
      {lastAttempt ? (
        <>
          <EmptyState
            icon={<Leaf className="size-6" />}
            title={t("nutrients.page.lastAttemptTitle")}
          />
          {/* Why the last import left nothing, and when: the one clue a
              person has for fixing the food tracker's setup. */}
          <Hint reason="operation" data-slot="nutrients-last-attempt">
            {t(lastAttemptReasonKey(lastAttempt.topReason))}{" "}
            {t("nutrients.page.lastAttemptAt", {
              date: fmt.dateTime(lastAttempt.at),
            })}
          </Hint>
        </>
      ) : androidPaired ? (
        <>
          <EmptyState
            icon={<Leaf className="size-6" />}
            title={t("nutrients.page.emptyTitle")}
          />
          <Hint reason="operation" data-slot="nutrients-empty-android">
            {t("nutrients.page.emptyAndroidHint")}
          </Hint>
        </>
      ) : (
        <EmptyState
          icon={<Leaf className="size-6" />}
          title={t("nutrients.page.emptyTitle")}
          action={
            // A food tracker posts its day totals with a measurement token;
            // the empty page names that route, so it opens it too. Not
            // before the device read settles: a paired phone must not see
            // the token route flash up first.
            androidPaired === false || devicesFailed ? (
              <Button asChild>
                <Link
                  href="/settings/api?new-token=1"
                  data-slot="nutrients-empty-token-link"
                >
                  <KeyRound aria-hidden="true" />
                  {t("nutrients.page.emptyTokenAction")}
                </Link>
              </Button>
            ) : undefined
          }
        />
      )}
    </SubPageShell>
  );
}
