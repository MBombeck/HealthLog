/**
 * Factors typed on the scan review for units a marker does not take yet
 * (#1785).
 *
 * A factor is held per marker and unit, not per row: two rows of one marker
 * in one unit share it, so typing it on either converts both, and both show
 * the value Save will store. Nothing is written while the person reviews.
 * Save first adds the units to their markers, each onto the set the server
 * holds at that moment (read fresh, not the set the scan came back with), and
 * then commits the rows, which the server converts with them.
 */
import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { apiGet, apiPut } from "@/lib/api/api-fetch";
import type { Locale } from "@/lib/i18n/config";
import { useTranslations } from "@/lib/i18n/context";
import type { MarkerUnitFactor } from "@/lib/labs/unit-conversion/convert";
import { normaliseLabUnit, sameLabUnit } from "@/lib/labs/unit-normalise";
import { queryKeys } from "@/lib/query-keys";

import { parseMarkerFactor } from "./biomarker-units";
import { duplicateStands, type OcrReviewRow } from "./ocr-review-types";
import type { BiomarkerDto } from "./types";

/** A factor as typed, for one unit of one marker. */
export interface FactorDraft {
  biomarkerId: string;
  unit: string;
  raw: string;
}

export type FactorDrafts = ReadonlyMap<string, FactorDraft>;

/** The marker a row will be filed under, when it already exists. */
export function filedUnder(row: OcrReviewRow): string | null {
  return row.biomarkerMatch === "existing"
    ? (row.chosenBiomarkerId ?? row.biomarkerId)
    : null;
}

function draftKey(biomarkerId: string, unit: string): string {
  return `${biomarkerId}\u0000${normaliseLabUnit(unit)}`;
}

/** The draft for a row's unit under its marker, if one was typed. */
export function draftFor(
  drafts: FactorDrafts,
  row: OcrReviewRow,
): FactorDraft | null {
  const id = filedUnder(row);
  if (id === null || !row.unit?.trim()) return null;
  return drafts.get(draftKey(id, row.unit)) ?? null;
}

/** `drafts` with one factor set; an empty `raw` keeps the field open. */
export function withDraft(
  drafts: FactorDrafts,
  biomarkerId: string,
  unit: string,
  raw: string,
): FactorDrafts {
  const next = new Map(drafts);
  next.set(draftKey(biomarkerId, unit), {
    biomarkerId,
    unit: unit.trim(),
    raw,
  });
  return next;
}

/** The units each marker gains from the valid drafts. */
export function pendingUnits(
  drafts: FactorDrafts,
  locale: Locale,
): Map<string, MarkerUnitFactor[]> {
  const out = new Map<string, MarkerUnitFactor[]>();
  for (const draft of drafts.values()) {
    const factor = parseMarkerFactor(draft.raw, locale);
    if (factor === null) continue;
    const list = out.get(draft.biomarkerId) ?? [];
    list.push({ unit: draft.unit, factor });
    out.set(draft.biomarkerId, list);
  }
  return out;
}

/** `base` with `added` laid over it; an added unit replaces one held. */
export function mergeMarkerUnits(
  base: readonly MarkerUnitFactor[],
  added: readonly MarkerUnitFactor[],
): MarkerUnitFactor[] {
  return [
    ...base.filter((u) => !added.some((a) => sameLabUnit(a.unit, u.unit))),
    ...added,
  ];
}

/** The pending units a saved row is in, by marker; a unit no row uses waits. */
export function unitsToSave(
  pending: ReadonlyMap<string, readonly MarkerUnitFactor[]>,
  saved: readonly OcrReviewRow[],
): Map<string, MarkerUnitFactor[]> {
  const out = new Map<string, MarkerUnitFactor[]>();
  for (const [biomarkerId, added] of pending) {
    const used = added.filter((u) =>
      saved.some(
        (r) =>
          filedUnder(r) === biomarkerId && sameLabUnit(r.unit ?? "", u.unit),
      ),
    );
    if (used.length > 0) out.set(biomarkerId, used);
  }
  return out;
}

/** Every row of a marker with a pending unit, judged with it. */
export function withPendingUnits(
  rows: readonly OcrReviewRow[],
  pending: ReadonlyMap<string, readonly MarkerUnitFactor[]>,
): OcrReviewRow[] {
  if (pending.size === 0) return [...rows];
  return rows.map((row) => {
    const id = filedUnder(row);
    const added = id === null ? undefined : pending.get(id);
    return added
      ? { ...row, markerUnits: mergeMarkerUnits(row.markerUnits, added) }
      : row;
  });
}

/**
 * An edited row back into the review's state. The editor sees the row with
 * the pending units laid over its marker's; the state keeps the marker's own,
 * so clearing a factor takes its unit away again. Choosing another marker
 * brings that marker's own units, which are kept.
 */
export function withBaseUnits(
  prev: OcrReviewRow,
  next: OcrReviewRow,
): OcrReviewRow {
  return filedUnder(prev) === filedUnder(next)
    ? { ...next, markerUnits: prev.markerUnits }
    : next;
}

/**
 * Tick every row of `row`'s marker in `row`'s unit, once a factor makes them
 * writable. A row flagged as a likely duplicate stays as it is.
 */
export function confirmSameUnit(
  rows: readonly OcrReviewRow[],
  row: OcrReviewRow,
): OcrReviewRow[] {
  const id = filedUnder(row);
  return rows.map((r) =>
    id !== null &&
    filedUnder(r) === id &&
    !duplicateStands(r) &&
    sameLabUnit(r.unit ?? "", row.unit ?? "")
      ? { ...r, confirmed: true }
      : r,
  );
}

export function useOcrMarkerUnits() {
  const { locale } = useTranslations();
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<FactorDrafts>(() => new Map());
  const pending = useMemo(() => pendingUnits(drafts, locale), [drafts, locale]);

  const setDraft = useCallback(
    (biomarkerId: string, unit: string, raw: string) =>
      setDrafts((prev) => withDraft(prev, biomarkerId, unit, raw)),
    [],
  );
  const reset = useCallback(() => setDrafts(new Map()), []);

  /**
   * Add the pending units the saved rows use to their markers, each onto the
   * set the server holds now.
   */
  const flush = useCallback(
    async (saved: readonly OcrReviewRow[]) => {
      const toSave = unitsToSave(pending, saved);
      for (const [biomarkerId, added] of toSave) {
        const key = queryKeys.biomarkerDetail(biomarkerId);
        const marker = await queryClient.fetchQuery({
          queryKey: key,
          queryFn: () => apiGet<BiomarkerDto>(`/api/biomarkers/${biomarkerId}`),
          staleTime: 0,
        });
        await apiPut<BiomarkerDto>(`/api/biomarkers/${biomarkerId}`, {
          units: mergeMarkerUnits(marker.units ?? [], added),
        });
        queryClient.invalidateQueries({ queryKey: key });
      }
      if (toSave.size > 0) {
        queryClient.invalidateQueries({ queryKey: queryKeys.biomarkers() });
      }
    },
    [pending, queryClient],
  );

  return { drafts, pending, setDraft, reset, flush };
}
