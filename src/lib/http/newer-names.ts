/**
 * Names 1.51 added to lists that shipped apps already draw: readiness parts,
 * nutrient codes, screen-time and sleep apnea measurement types. A released app has no word
 * for them and shows the raw id ("sleepDebt", "trans_fat") or "Unknown
 * metric", and no later server release can teach it one.
 *
 * So a Bearer client gets them only once it names their feature key in the
 * header it already names the ask-only categories in. Everybody else keeps
 * the rows 1.50 served. The web always gets everything.
 */
import {
  HERO_ITEM_KINDS_HEADER,
  namedByClient,
} from "@/lib/dashboard/widgets/held-kinds";
import type { ServerFeature } from "@/lib/server-features";

/** The feature keys a client names to get the newer rows of each list. */
export const NEWER_NAME_FEATURES = [
  "insights.readiness-night-parts",
  "nutrients.meal-codes",
  "health-connect.screen-time",
  "sleep.pap-nights",
] as const satisfies readonly ServerFeature[];

export type NewerNameFeature = (typeof NEWER_NAME_FEATURES)[number];

/** Whether the caller can show the names `feature` added. */
export function readsNewerNames(
  auth: { authMethod: "cookie" | "bearer" },
  request: Request,
  feature: NewerNameFeature,
): boolean {
  if (auth.authMethod !== "bearer") return true;
  return namedByClient(request.headers.get(HERO_ITEM_KINDS_HEADER)).has(
    feature,
  );
}
