import type { MeasurementListFilters } from "./use-measurement-list-filters";

/** The list's filters as "Delete all matching" sends them. */
export interface DeleteMatchingFilter {
  type: string | undefined;
  sourceEq: string | undefined;
  from: string | undefined;
  to: string | undefined;
  valueMin: number | undefined;
  valueMax: number | undefined;
}

/**
 * The list's own filters, as "Delete all matching" sends them. The value
 * range filters single readings only, as the read does.
 */
export function deleteMatchingFilterOf(
  filters: MeasurementListFilters,
): DeleteMatchingFilter {
  return {
    type: filters.typeFilter === "ALL" ? undefined : filters.typeFilter,
    sourceEq: filters.sourceEq,
    from: filters.fromIso,
    to: filters.toIso,
    valueMin: filters.isDayGroupedFilter ? undefined : filters.valueMin,
    valueMax: filters.isDayGroupedFilter ? undefined : filters.valueMax,
  };
}

/** Whether the filters narrow the list enough to offer the action. */
export function canDeleteMatching(filter: DeleteMatchingFilter): boolean {
  return (
    filter.type !== undefined ||
    filter.sourceEq !== undefined ||
    filter.from !== undefined ||
    filter.to !== undefined
  );
}

/** The request body: only the filters that are set. */
export function deleteMatchingBody(filter: DeleteMatchingFilter) {
  return {
    ...(filter.type !== undefined && { type: filter.type }),
    ...(filter.sourceEq !== undefined && { sourceEq: filter.sourceEq }),
    ...(filter.from !== undefined && { from: filter.from }),
    ...(filter.to !== undefined && { to: filter.to }),
    ...(filter.valueMin !== undefined && { valueMin: filter.valueMin }),
    ...(filter.valueMax !== undefined && { valueMax: filter.valueMax }),
  };
}
