import type { useTranslations } from "@/lib/i18n/context";
import { NUTRIENT_SOURCE_LABEL_KEYS } from "@/lib/i18n/source-labels";
import { NUTRIENT_SOURCE, isNutrientSource } from "@/lib/nutrients/sources";

import type { NutrientDailySeries } from "./types";

/**
 * The sources a day's amount counted, on one line. Health Connect is a relay,
 * so the app behind it stands beside it when it is known ("Health Connect,
 * MacroFactor"), as a reading's origin does in the measurement list. Health
 * Connect's own app carries the relay's name and is not repeated.
 */
export function nutrientDaySources(
  day: Pick<NutrientDailySeries["days"][number], "bySource" | "sourceApp">,
  t: ReturnType<typeof useTranslations>["t"],
): string {
  const names = Object.keys(day.bySource ?? {})
    .filter(isNutrientSource)
    .flatMap((source) => [
      t(NUTRIENT_SOURCE_LABEL_KEYS[source]),
      ...(source === NUTRIENT_SOURCE.HEALTH_CONNECT && day.sourceApp
        ? [day.sourceApp]
        : []),
    ]);
  return [...new Set(names)].join(", ");
}
