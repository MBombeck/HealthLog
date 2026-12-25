/**
 * The measurement list's filters as a Prisma `where`: the one rule the plain
 * list page reads with and "delete all matching" deletes with, so the rows a
 * person sees under a filter are exactly the rows that filter deletes.
 */
import type {
  MeasurementSource,
  MeasurementType,
  Prisma,
} from "@/generated/prisma/client";

export interface MeasurementListFilter {
  type?: MeasurementType;
  sourceEq?: MeasurementSource;
  from?: Date;
  to?: Date;
  valueMin?: number;
  valueMax?: number;
  /**
   * Types the calling app cannot name (`heldMeasurementTypes`): left out of a
   * filter over every type. A filter on one type is that type's.
   */
  heldTypes?: readonly MeasurementType[];
}

export function measurementFilterWhere(
  userId: string,
  filter: MeasurementListFilter,
) {
  const { type, sourceEq, from, to, valueMin, valueMax, heldTypes } = filter;
  return {
    userId,
    // Soft-deleted readings are invisible to every list / count / aggregate
    // read. The dedicated `sync/state` route keeps surfacing them via its
    // own filter so iOS can reconcile tombstones; every other consumer (list
    // view, analytics fan-out, dashboard read paths) must never include them.
    deletedAt: null,
    ...(type
      ? { type }
      : heldTypes?.length && { type: { notIn: [...heldTypes] } }),
    // Management-list source filter. Distinct from the `source=rollup`
    // opt-in (which selects the rollup read tier); `sourceEq` narrows the
    // plain list to one ingest source.
    ...(sourceEq && { source: sourceEq }),
    // Value-range filter. Open-ended on either side; the validator has
    // already rejected an inverted `valueMin > valueMax`.
    ...(valueMin != null || valueMax != null
      ? {
          value: {
            ...(valueMin != null && { gte: valueMin }),
            ...(valueMax != null && { lte: valueMax }),
          },
        }
      : {}),
    ...(from || to
      ? {
          measuredAt: {
            ...(from && { gte: from }),
            ...(to && { lte: to }),
          },
        }
      : {}),
  } satisfies Prisma.MeasurementWhereInput;
}
