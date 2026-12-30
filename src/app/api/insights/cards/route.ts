/**
 * GET /api/insights/cards — the alerts of the Insights overview as the native
 * apps' insight cards (id, title, summary, severity, recommendations,
 * provider).
 *
 * The alerts are the ones `/api/insights/comprehensive` answers with, from
 * the same computed body: this route used to read the record and compute the
 * inputs a second time, and each rule corrected in the overview went past it.
 *
 * Every card is a rule alert: deterministic text from the threshold engine,
 * never model output. So the route carries no AI gate and no `insights`
 * module gate (the AI analysis opt-out), `summary` is never null, and
 * `provider` is `"rules"`.
 */
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiError, apiSuccess } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import {
  localiseAlerts,
  type HealthAlert,
} from "@/lib/analytics/health-alerts";
import { resolveUnitPreferences } from "@/lib/measurements/display-transform";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { alertsForModules } from "@/lib/insights/comprehensive-overview/module-mask";
import { readComprehensiveOverview } from "@/lib/insights/comprehensive-overview/overview";
import { resolveModuleMap } from "@/lib/modules/gate";
import { checkAnalyticsReadRateLimit } from "@/lib/rate-limit";

type Severity = "alert" | "caution" | "info" | "good";

function toSeverity(level: HealthAlert["level"]): Severity {
  switch (level) {
    case "danger":
      return "alert";
    case "warning":
      return "caution";
    case "success":
      return "good";
    default:
      return "info";
  }
}

interface InsightRecommendation {
  id: string;
  label: string;
  actionURL: string | null;
}

interface InsightCard {
  id: string;
  title: string;
  summary: string;
  body: string | null;
  severity: Severity;
  recommendations: InsightRecommendation[];
  generatedAt: string;
  provider: string;
}

export const dynamic = "force-dynamic";

export const GET = apiHandler(async () => {
  // MANAGE-level read: computed over the whole record, with no provider
  // anywhere on the path.
  const { user, actor } = await requireRecordAuth("manage", "record");
  annotate({ action: { name: "insights.cards" } });
  const rl = await checkAnalyticsReadRateLimit(user.id);
  if (!rl.allowed) {
    return apiError("Too many analytics requests. Please retry later.", 429);
  }

  const { body } = await readComprehensiveOverview(user);
  // Worded in the reader's language: the app's `Accept-Language` on a
  // Bearer request, else the locale cookie or the reader's stored language.
  const locale = await resolveServerLocale({
    userLocale: actor.locale ?? null,
  });
  const alerts = alertsForModules(body.alerts, await resolveModuleMap(user.id));
  return apiSuccess(
    toCards(localiseAlerts(alerts, locale, resolveUnitPreferences(actor))),
  );
});

/** Each alert as an iOS insight card. The rule engine wrote them, not a model. */
function toCards(alerts: HealthAlert[]): InsightCard[] {
  const generatedAt = new Date().toISOString();
  return alerts.map((alert, idx) => ({
    id: `alert-${idx + 1}`,
    title: alert.title,
    summary: alert.message,
    body: null,
    severity: toSeverity(alert.level),
    recommendations: [],
    generatedAt,
    provider: "rules",
  }));
}
