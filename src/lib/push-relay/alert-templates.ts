/**
 * Which template a sealed alert names, per event type.
 *
 * A sealed push carries its template name in `t`, and the app shows the
 * server's title and body only for the templates it was built with
 * (`RelayTemplate.knownAlerts`). Any other `t` becomes "New notification.
 * Open HealthLog to see it.", quiet, while the ledger here books `ok`. The
 * server used to name the template after the event type, and seven kinds of
 * alert reached the phone as that placeholder.
 *
 * So the list of what the released app shows stands here, and every event
 * type names one of its entries. An event the app has no template for goes
 * out as `REMINDER`, the template the app shows with the server's own words;
 * `ui.thread` and `ui.category` still say which event it is. A phone keeps
 * the build it has, so an event moves off `REMINDER` only once no supported
 * build lacks its template, not when a new build learns it.
 */
import type { SentEventType } from "@/lib/notifications/types";

/**
 * The alert templates the app shows with their text, as shipped in 1.7.0 to
 * 1.7.2 (`HealthLog/PushRelay/RelayPushTemplates.swift`). A name is added
 * only when every supported build has it.
 */
export const APP_ALERT_TEMPLATES = [
  "MEDICATION_REMINDER",
  "REMINDER",
  "SYSTEM_ALERT",
  "SECURITY_ALERT",
  "MEDICATION_INTAKE_RECORDED",
  "RELAY_TEST",
  "MOOD_REMINDER",
  "MEASUREMENT_REMINDER",
  "DAILY_BRIEFING_NUDGE",
  "MEDICATION_LOW_STOCK",
  "THRESHOLD_NUDGE",
  "SYNC_STALLED",
  "EMERGENCY_CARD_WALLET_READY",
] as const;
export type AppAlertTemplate = (typeof APP_ALERT_TEMPLATES)[number];

/** The template of an alert the app has no template of its own for. */
export const GENERIC_ALERT_TEMPLATE = "REMINDER" satisfies AppAlertTemplate;

/** Every sent event type but the silent sync, which is no alert. */
export const SEALED_ALERT_TEMPLATE: Record<
  Exclude<SentEventType, "MEDICATION_INTAKE_SYNC">,
  AppAlertTemplate
> = {
  MEDICATION_REMINDER: "MEDICATION_REMINDER",
  MEDICATION_LOW_STOCK: "MEDICATION_LOW_STOCK",
  MEDICATION_INTAKE_RECORDED: "MEDICATION_INTAKE_RECORDED",
  MEASUREMENT_REMINDER: "MEASUREMENT_REMINDER",
  MOOD_REMINDER: "MOOD_REMINDER",
  SYSTEM_ALERT: "SYSTEM_ALERT",
  SECURITY_ALERT: "SECURITY_ALERT",
  SYNC_STALLED: "SYNC_STALLED",
  EMERGENCY_CARD_WALLET_READY: "EMERGENCY_CARD_WALLET_READY",
  MEASUREMENT_ANOMALY: GENERIC_ALERT_TEMPLATE,
  COACH_NUDGE: GENERIC_ALERT_TEMPLATE,
  DAILY_BRIEFING: GENERIC_ALERT_TEMPLATE,
  SHARED_RECORD_INTAKE: GENERIC_ALERT_TEMPLATE,
  BACKUP_HEALTH: GENERIC_ALERT_TEMPLATE,
  SEIZURE_CLUSTER: GENERIC_ALERT_TEMPLATE,
  CYCLE_PERIOD_SOON: GENERIC_ALERT_TEMPLATE,
  CYCLE_PERIOD_CONFIRM: GENERIC_ALERT_TEMPLATE,
  CYCLE_FERTILE_SOON: GENERIC_ALERT_TEMPLATE,
};

export function sealedAlertTemplate(eventType: string): AppAlertTemplate {
  return (
    (SEALED_ALERT_TEMPLATE as Record<string, AppAlertTemplate>)[eventType] ??
    GENERIC_ALERT_TEMPLATE
  );
}

/**
 * Alerts whose body names a medication under a template the app's "hide the
 * medication name" switch does not cover: it covers the medication
 * reminder and the low-stock notice only, and the switch lives on the
 * phone. These go without a body; the title says who marked a dose and the
 * app shows the rest.
 */
export const BODY_NAMES_MEDICATION: ReadonlySet<string> = new Set([
  "SHARED_RECORD_INTAKE",
] satisfies SentEventType[]);
