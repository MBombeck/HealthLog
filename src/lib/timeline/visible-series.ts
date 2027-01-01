import type { MeasurementType } from "@/generated/prisma/enums";
import { isTimelineRecordKey } from "@/lib/day/contract";
import { measurementTypeVisible } from "@/lib/day/sections";

import type { TimelineAccess } from "./lanes";
import { MOOD_SERIES_KEY } from "./series";

/**
 * The measurement types and the mood score among `keys` that the caller may
 * see. Lab markers, symptoms and own metrics are left to their own readers,
 * which check their own section.
 */
export function visibleSeriesKeys(
  keys: readonly string[],
  access: TimelineAccess,
): string[] {
  return keys.filter((key) =>
    isTimelineRecordKey(key)
      ? false
      : key === MOOD_SERIES_KEY
        ? access.modules.mood !== false && access.domainVisible("mind")
        : access.domainVisible("measurements") &&
          measurementTypeVisible(key as MeasurementType, access.modules),
  );
}
