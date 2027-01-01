"use client";

/**
 * Further units a marker takes readings in, each with the
 * factor the person sets.
 *
 * A lab that prints a count as "mil/mm3" means one number on its own reports
 * and another on someone else's, so the app does not guess: the person says
 * what one of that unit is in the marker's unit. From then on a reading in it
 * is stored converted, and the scan review shows the printed value and the
 * converted one side by side before Save, so a wrong factor shows there.
 *
 * Every change sends the whole set (`PUT /api/biomarkers/{id}` with `units`),
 * the way the aliases next door do. The set shown and the set a change starts
 * from are the marker's detail read, fetched afresh before the save, so a unit
 * added in another tab or by a scan review in the meantime is kept rather than
 * dropped by a set this sheet held since it opened. The scan review takes a
 * factor on the row itself (`use-ocr-marker-units.ts`).
 */
import { useState } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { Loader2, Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError, apiGet, apiPut } from "@/lib/api/api-fetch";
import type { Locale } from "@/lib/i18n/config";
import { useTranslations } from "@/lib/i18n/context";
import { labUnitDisplay, markerHasNoUnit } from "@/lib/labs/dimensionless";
import type { MarkerUnitFactor } from "@/lib/labs/unit-conversion/convert";
import { sameLabUnit } from "@/lib/labs/unit-normalise";
import { parseDecimalEntry } from "@/lib/measurements/entry-units";
import { queryKeys } from "@/lib/query-keys";

import { useLabNumber } from "./use-lab-format";
import type { BiomarkerDto } from "./types";

/** Longest unit the server stores for a marker unit. */
export const MARKER_UNIT_MAX = 32;

/** A factor the server takes: finite, above zero, at most 10^12. */
export function parseMarkerFactor(raw: string, locale: Locale): number | null {
  const n = parseDecimalEntry(raw, locale);
  return n !== null && n > 0 && n <= 1e12 ? n : null;
}

/** The sentence for a refused save, from the server's error code. */
function refusalText(
  err: unknown,
  t: (key: string, params?: Record<string, string>) => string,
): string {
  const code = err instanceof ApiError ? err.meta?.errorCode : undefined;
  const unit =
    err instanceof ApiError && typeof err.meta?.unit === "string"
      ? labUnitDisplay(err.meta.unit)
      : "";
  if (code === "biomarkers.units.same_as_marker_unit") {
    return t("labs.units.sameAsMarker", { unit });
  }
  if (code === "biomarkers.units.duplicate") {
    return t("labs.units.duplicate", { unit });
  }
  return t("common.saveFailed");
}

/** One change to a marker's units: a unit added (or its factor set), or one taken out. */
export type MarkerUnitEdit = { add: MarkerUnitFactor } | { remove: string };

/** `units` with `edit` applied. */
export function applyMarkerUnitEdit(
  units: readonly MarkerUnitFactor[],
  edit: MarkerUnitEdit,
): MarkerUnitFactor[] {
  const unit = "add" in edit ? edit.add.unit : edit.remove;
  const rest = units.filter((u) => !sameLabUnit(u.unit, unit));
  return "add" in edit ? [...rest, edit.add] : rest;
}

function fetchMarker(biomarkerId: string) {
  return apiGet<BiomarkerDto>(`/api/biomarkers/${biomarkerId}`);
}

/**
 * Apply `edit` to the set the server holds now and store the result. The
 * marker is read afresh first: the set this sheet shows may be older than one
 * another tab or a scan review stored since.
 */
export async function saveMarkerUnitEdit(
  queryClient: QueryClient,
  biomarkerId: string,
  edit: MarkerUnitEdit,
  /** The marker's unit as shown where the factor was typed. */
  shownUnit: string,
): Promise<BiomarkerDto> {
  const current = await queryClient.fetchQuery({
    queryKey: queryKeys.biomarkerDetail(biomarkerId),
    queryFn: () => fetchMarker(biomarkerId),
    staleTime: 0,
  });
  return apiPut<BiomarkerDto>(`/api/biomarkers/${biomarkerId}`, {
    units: applyMarkerUnitEdit(current.units ?? [], edit),
    numbersUnit: "add" in edit ? shownUnit : current.unit,
  });
}

/** Save one change to a marker's units; refreshes every read of the marker. */
function useSaveMarkerUnits(
  biomarkerId: string,
  shownUnit: string,
  onSaved?: () => void,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (edit: MarkerUnitEdit) =>
      saveMarkerUnitEdit(queryClient, biomarkerId, edit, shownUnit),
    onSuccess: (marker) => {
      const key = queryKeys.biomarkerDetail(biomarkerId);
      queryClient.setQueryData<BiomarkerDto>(key, (old) =>
        old ? { ...old, units: marker.units } : old,
      );
      queryClient.invalidateQueries({ queryKey: key });
      queryClient.invalidateQueries({ queryKey: queryKeys.biomarkers() });
      onSaved?.();
    },
  });
}

/** "1 mil/mm3 = 1,000 10^3/µL". */
function FactorLine({
  unit,
  factor,
  markerUnit,
}: {
  unit: string;
  factor: number;
  markerUnit: string;
}) {
  const { t } = useTranslations();
  const labNumber = useLabNumber();
  return (
    <>
      {t("labs.units.factorLine", {
        unit: labUnitDisplay(unit),
        factor: labNumber(factor),
        markerUnit: labUnitDisplay(markerUnit),
      })}
    </>
  );
}

export function BiomarkerUnits({
  marker,
  canEdit,
}: {
  marker: Pick<BiomarkerDto, "id" | "name" | "unit" | "units">;
  canEdit: boolean;
}) {
  const { t, locale } = useTranslations();
  // The set shown is the marker's detail read, so it follows a change made
  // elsewhere; the marker the sheet opened with stands in until it arrives.
  const { data: current } = useQuery({
    queryKey: queryKeys.biomarkerDetail(marker.id),
    queryFn: () => fetchMarker(marker.id),
  });
  const units = current?.units ?? marker.units ?? [];
  const [unitDraft, setUnitDraft] = useState("");
  const [factorDraft, setFactorDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = useSaveMarkerUnits(marker.id, marker.unit, () => {
    setUnitDraft("");
    setFactorDraft("");
    setError(null);
  });

  // A factor points into the marker's unit; without one there is nothing to
  // point into, and the unit is set on the marker first.
  if (markerHasNoUnit(marker.unit)) return null;
  if (units.length === 0 && !canEdit) return null;

  const unit = unitDraft.trim();
  const factor = parseMarkerFactor(factorDraft, locale);
  const clash =
    unit !== "" &&
    (sameLabUnit(unit, marker.unit) ||
      units.some((u) => sameLabUnit(u.unit, unit)));

  const submit = (edit: MarkerUnitEdit) =>
    save.mutate(edit, { onError: (err) => setError(refusalText(err, t)) });

  return (
    <div className="space-y-2" data-slot="biomarker-units">
      <p className="text-muted-foreground text-xs font-medium">
        {t("labs.units.title")}
      </p>
      {units.length > 0 ? (
        <ul className="divide-border/70 divide-y text-sm">
          {units.map((entry) => (
            <li
              key={entry.unit}
              className="flex min-h-11 items-center justify-between gap-2 tabular-nums"
              data-slot="biomarker-unit-row"
            >
              <span className="min-w-0 break-words">
                <FactorLine
                  unit={entry.unit}
                  factor={entry.factor}
                  markerUnit={marker.unit}
                />
              </span>
              {canEdit ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => submit({ remove: entry.unit })}
                  disabled={save.isPending}
                  aria-label={t("labs.units.remove", {
                    unit: labUnitDisplay(entry.unit),
                  })}
                >
                  <X className="size-4" aria-hidden />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {canEdit ? (
        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (unit === "" || factor === null || clash) return;
            submit({ add: { unit, factor } });
          }}
        >
          {/* One row, like the spellings above: unit, factor, add. */}
          <div className="flex items-center gap-2">
            <Input
              value={unitDraft}
              onChange={(event) => setUnitDraft(event.target.value)}
              maxLength={MARKER_UNIT_MAX}
              placeholder={t("labs.units.unitLabel")}
              aria-label={t("labs.units.unitLabel")}
              aria-invalid={clash || undefined}
              className="min-w-0 flex-1"
            />
            <Input
              inputMode="decimal"
              value={factorDraft}
              onChange={(event) => setFactorDraft(event.target.value)}
              placeholder={t("labs.units.factorLabel")}
              aria-label={t("labs.units.factorLabel")}
              className="w-24 shrink-0"
            />
            <Button
              type="submit"
              variant="outline"
              size="sm"
              className="shrink-0"
              disabled={
                save.isPending || unit === "" || factor === null || clash
              }
            >
              {save.isPending ? (
                <Loader2
                  className="size-4 animate-spin motion-reduce:animate-none"
                  aria-hidden
                />
              ) : (
                <Plus className="size-4" aria-hidden />
              )}
              {t("labs.units.add")}
            </Button>
          </div>
          {unit !== "" && factor !== null && !clash ? (
            <p
              className="text-muted-foreground text-xs tabular-nums"
              data-slot="biomarker-unit-preview"
            >
              <FactorLine
                unit={unit}
                factor={factor}
                markerUnit={marker.unit}
              />
            </p>
          ) : null}
          {clash ? (
            <p className="text-destructive text-xs">
              {sameLabUnit(unit, marker.unit)
                ? t("labs.units.sameAsMarker", { unit: labUnitDisplay(unit) })
                : t("labs.units.duplicate", { unit: labUnitDisplay(unit) })}
            </p>
          ) : null}
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}
