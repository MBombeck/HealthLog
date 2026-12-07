/**
 * The readings a Health Connect batch refused as out of range, by type, with
 * the lowest and highest refused value. A count alone says that something
 * was turned away; the span says whether it was a missing estimate (0), a
 * slipped unit or a value just past the band, which is what deciding about
 * the band needs. Numbers only: no time, no record id, no row.
 */
import { annotate, getEvent } from "@/lib/logging/context";
import { ownRecord, ownValue } from "@/lib/own-key";

/** Meta key on the request's log line (`health_connect.batch`). */
export const HC_REFUSED_VALUES_META_KEY = "out_of_range_values";

interface RefusedValueSpan {
  count: number;
  min: number;
  max: number;
}

type RefusedValues = Record<string, RefusedValueSpan>;

/** `existing` with `entries` folded in; neither input is changed. */
export function foldRefusedValues(
  existing: RefusedValues | undefined,
  entries: ReadonlyArray<{ type: string; value: number }>,
): RefusedValues {
  const out = ownRecord<RefusedValueSpan>();
  for (const [type, span] of Object.entries(existing ?? {})) {
    out[type] = { ...span };
  }
  for (const { type, value } of entries) {
    // NaN or Infinity is counted; it has no place on a min/max.
    const finite = Number.isFinite(value);
    const span = ownValue(out, type);
    if (!span) {
      out[type] = {
        count: 1,
        min: finite ? value : Number.NaN,
        max: finite ? value : Number.NaN,
      };
      continue;
    }
    span.count += 1;
    if (finite) {
      span.min = Number.isNaN(span.min) ? value : Math.min(span.min, value);
      span.max = Number.isNaN(span.max) ? value : Math.max(span.max, value);
    }
  }
  return out;
}

/** Fold refused readings onto the ambient wide event; a no-op outside one. */
export function noteRefusedValues(
  entries: ReadonlyArray<{ type: string; value: number }>,
): void {
  if (entries.length === 0) return;
  const evt = getEvent();
  if (!evt) return;
  const prior = evt.toJSON().meta?.[HC_REFUSED_VALUES_META_KEY];
  annotate({
    meta: {
      [HC_REFUSED_VALUES_META_KEY]: foldRefusedValues(
        prior !== null && typeof prior === "object"
          ? (prior as RefusedValues)
          : undefined,
        entries,
      ),
    },
  });
}
