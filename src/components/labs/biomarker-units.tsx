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
 * the way the aliases next door do. `AddMarkerUnit` is the one-unit form the
 * scan review offers on a row whose unit the marker does not take yet.
 */
import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, apiPut } from "@/lib/api/api-fetch";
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
export function parseMarkerFactor(raw: string): number | null {
  const n = parseDecimalEntry(raw);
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
  return t("labs.units.saveError");
}

/** Save a marker's whole set of units; refreshes every read of the marker. */
function useSaveMarkerUnits(
  biomarkerId: string,
  onSaved?: (marker: BiomarkerDto) => void,
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (units: MarkerUnitFactor[]) =>
      apiPut<BiomarkerDto>(`/api/biomarkers/${biomarkerId}`, { units }),
    onSuccess: (marker) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.biomarkerDetail(biomarkerId),
      });
      queryClient.invalidateQueries({ queryKey: queryKeys.biomarkers() });
      onSaved?.(marker);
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
  const { t } = useTranslations();
  const fieldId = useId();
  // The sheet holds the marker it opened with; the saved set comes back on
  // the response and is shown from there.
  const [units, setUnits] = useState<MarkerUnitFactor[]>(
    () => marker.units ?? [],
  );
  const [unitDraft, setUnitDraft] = useState("");
  const [factorDraft, setFactorDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = useSaveMarkerUnits(marker.id, (saved) => {
    setUnits(saved.units ?? []);
    setUnitDraft("");
    setFactorDraft("");
    setError(null);
  });

  // A factor points into the marker's unit; without one there is nothing to
  // point into, and the unit is set on the marker first.
  if (markerHasNoUnit(marker.unit)) return null;
  if (units.length === 0 && !canEdit) return null;

  const unit = unitDraft.trim();
  const factor = parseMarkerFactor(factorDraft);
  const clash =
    unit !== "" &&
    (sameLabUnit(unit, marker.unit) ||
      units.some((u) => sameLabUnit(u.unit, unit)));

  const submit = (next: MarkerUnitFactor[]) =>
    save.mutate(next, { onError: (err) => setError(refusalText(err, t)) });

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
                  onClick={() =>
                    submit(units.filter((u) => u.unit !== entry.unit))
                  }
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
            submit([...units, { unit, factor }]);
          }}
        >
          <div className="grid grid-cols-2 gap-2">
            <div className="min-w-0 space-y-1">
              <Label htmlFor={`${fieldId}-unit`} className="text-xs">
                {t("labs.units.unitLabel")}
              </Label>
              <Input
                id={`${fieldId}-unit`}
                value={unitDraft}
                onChange={(event) => setUnitDraft(event.target.value)}
                maxLength={MARKER_UNIT_MAX}
                placeholder={t("labs.units.unitPlaceholder")}
                aria-invalid={clash || undefined}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor={`${fieldId}-factor`} className="text-xs">
                {t("labs.units.factorLabel")}
              </Label>
              <Input
                id={`${fieldId}-factor`}
                inputMode="decimal"
                value={factorDraft}
                onChange={(event) => setFactorDraft(event.target.value)}
              />
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <p
              className="text-muted-foreground min-w-0 text-xs tabular-nums"
              data-slot="biomarker-unit-preview"
            >
              {unit !== "" && factor !== null && !clash ? (
                <FactorLine
                  unit={unit}
                  factor={factor}
                  markerUnit={marker.unit}
                />
              ) : null}
            </p>
            <Button
              type="submit"
              variant="outline"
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

/**
 * The scan review's offer on a row whose unit its marker does not take: add
 * the unit to the marker with a factor, seeing what the row's value becomes
 * before anything is saved. The marker's existing units are kept.
 */
export function AddMarkerUnit(props: {
  biomarkerId: string;
  markerName: string;
  markerUnit: string;
  existing: readonly MarkerUnitFactor[];
  /** The unit the row states. */
  unit: string;
  /** The row's value, for the preview; null when it has none yet. */
  value: number | null;
  /** The marker's units after the save. */
  onAdded: (units: MarkerUnitFactor[]) => void;
}) {
  const { t } = useTranslations();
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        data-slot="ocr-row-add-unit"
      >
        <Plus className="size-4" aria-hidden />
        {t("labs.units.addToMarker", {
          unit: labUnitDisplay(props.unit),
          name: props.markerName,
        })}
      </Button>
    );
  }
  return <AddMarkerUnitForm {...props} onClose={() => setOpen(false)} />;
}

/** The open form: the factor, what the row becomes, and the save. */
function AddMarkerUnitForm({
  biomarkerId,
  markerUnit,
  existing,
  unit,
  value,
  onAdded,
  onClose,
}: {
  biomarkerId: string;
  markerUnit: string;
  existing: readonly MarkerUnitFactor[];
  unit: string;
  value: number | null;
  onAdded: (units: MarkerUnitFactor[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslations();
  const fieldId = useId();
  const labNumber = useLabNumber();
  const [factorDraft, setFactorDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = useSaveMarkerUnits(biomarkerId, (saved) => {
    onClose();
    onAdded(saved.units ?? []);
  });
  const factor = parseMarkerFactor(factorDraft);

  return (
    <form
      className="basis-full space-y-2"
      data-slot="ocr-row-add-unit-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (factor === null) return;
        save.mutate([...existing, { unit: unit.trim(), factor }], {
          onError: (err) => setError(refusalText(err, t)),
        });
      }}
    >
      <Label htmlFor={`${fieldId}-factor`} className="text-xs">
        {t("labs.units.factorQuestion", {
          unit: labUnitDisplay(unit),
          markerUnit: labUnitDisplay(markerUnit),
        })}
      </Label>
      <div className="flex items-center gap-2">
        <Input
          id={`${fieldId}-factor`}
          inputMode="decimal"
          value={factorDraft}
          autoFocus
          className="min-w-0 flex-1"
          onChange={(event) => setFactorDraft(event.target.value)}
        />
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button
          type="submit"
          variant="outline"
          disabled={save.isPending || factor === null}
        >
          {save.isPending ? (
            <Loader2
              className="size-4 animate-spin motion-reduce:animate-none"
              aria-hidden
            />
          ) : null}
          {t("labs.units.add")}
        </Button>
      </div>
      {factor !== null && value !== null ? (
        // What Save would store, beside what the report printed, before the
        // factor is kept: a factor off by a thousand shows here.
        <p
          className="text-xs tabular-nums"
          data-slot="ocr-row-add-unit-preview"
        >
          {t("labs.units.preview", {
            statedValue: labNumber(value),
            unit: labUnitDisplay(unit),
            value: labNumber(value * factor, value),
            markerUnit: labUnitDisplay(markerUnit),
          })}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      ) : null}
    </form>
  );
}
