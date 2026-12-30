/**
 * Names 1.51 added to lists that shipped apps already draw: readiness parts,
 * nutrient codes, screen-time and sleep apnea measurement types, the report's
 * section with the questions for a visit, a medication on the skin. A released app has no word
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
import type { CoachProvenanceMetric } from "@/lib/ai/coach/provenance-metric";
import { SCREEN_TIME_FIGURES } from "@/lib/screen-time/day-rule";
import { PAP_TYPES } from "@/lib/sleep/pap-nights";
import type { ReportLeafId } from "@/lib/report-selection/catalogue";
import type { ServerFeature } from "@/lib/server-features";

/** The feature keys a client names to get the newer rows of each list. */
export const NEWER_NAME_FEATURES = [
  "insights.readiness-night-parts",
  "nutrients.meal-codes",
  "health-connect.screen-time",
  "sleep.pap-nights",
  "encounters.questions",
  "medication.topical",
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

/**
 * The report sections the caller may be offered. The questions for a visit
 * print only when the request names the visit, so an app that does not know
 * that would offer a section that never appears.
 */
export function readsReportLeaf(
  auth: { authMethod: "cookie" | "bearer" },
  request: Request,
): (leaf: ReportLeafId) => boolean {
  const questions = readsNewerNames(auth, request, "encounters.questions");
  return (leaf) => leaf !== "VISIT_QUESTIONS" || questions;
}

/**
 * The measurement types the caller has no word for: it would list them as
 * "Unknown metric", several rows a day. The list, its aggregate and "delete
 * all matching" leave the same ones out, so a delete takes only what was
 * shown.
 */
export function heldMeasurementTypes(
  auth: { authMethod: "cookie" | "bearer" },
  request: Request,
): ((typeof SCREEN_TIME_FIGURES)[number] | (typeof PAP_TYPES)[number])[] {
  return [
    ...(readsNewerNames(auth, request, "health-connect.screen-time")
      ? []
      : SCREEN_TIME_FIGURES),
    ...(readsNewerNames(auth, request, "sleep.pap-nights") ? [] : PAP_TYPES),
  ];
}

/**
 * The Coach topics the caller has no word for: an app shows each one a reply
 * read as a chip and prints the key of one it does not know. Left out when a
 * reply is sent or read again; the stored message keeps them.
 */
export function heldCoachMetrics(
  auth: { authMethod: "cookie" | "bearer" },
  request: Request,
): CoachProvenanceMetric[] {
  return readsNewerNames(auth, request, "health-connect.screen-time")
    ? []
    : ["screen_time", "screen_time_evening"];
}
