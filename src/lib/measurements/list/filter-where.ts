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
import type { HiddenMeasurements } from "@/lib/sharing/acting-domains";
import { COMPUTED_READINESS } from "@/lib/sharing/scope";

export interface MeasurementListFilter {
  type?: MeasurementType;
  /**
   * What the caller's grant does not open (`actingHiddenMeasurements`), and
   * the kinds the calling app cannot name (`heldMeasurementTypes`). The kinds
   * are left out when no `type` is named; a query for one the grant hides is
   * answered before it gets here.
   */
  hidden?: HiddenMeasurements;
  sourceEq?: MeasurementSource;
  from?: Date;
  to?: Date;
  valueMin?: number;
  valueMax?: number;
}

export function measurementFilterWhere(
  userId: string,
  filter: MeasurementListFilter,
) {
  const { type, hidden, sourceEq, from, to, valueMin, valueMax } = filter;
  const hiddenTypes = hidden?.types ?? [];
  return {
    userId,
    // Soft-deleted readings are invisible to every list / count / aggregate
    // read. The dedicated `sync/state` route keeps surfacing them via its
    // own filter so iOS can reconcile tombstones; every other consumer (list
    // view, analytics fan-out, dashboard read paths) must never include them.
    deletedAt: null,
    ...(type
      ? { type }
      : hiddenTypes.length > 0 && { type: { notIn: [...hiddenTypes] } }),
    ...(hidden?.readiness && { NOT: COMPUTED_READINESS }),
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
