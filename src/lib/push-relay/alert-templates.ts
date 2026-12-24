/**
 * Which template a sealed alert names.
 *
 * A sealed push carries its template name in `t`, and the app shows the
 * server's title and body only for the templates it was built with
 * (`RelayTemplate.knownAlerts`). Any other `t` becomes "New notification.
 * Open HealthLog to see it.", quiet, while the ledger here books `ok`. So an
 * event the released app has no template for goes out as `REMINDER`, which
 * the app shows with the server's own words; `ui.thread` and `ui.category`
 * still say which event it is.
 */

/** The template of an alert the app has no template of its own for. */
export const GENERIC_ALERT_TEMPLATE = "REMINDER";

/**
 * The alert templates the app shows with their text, as shipped in 1.7.0 to
 * 1.7.2 (`HealthLog/PushRelay/RelayPushTemplates.swift`). A phone keeps the
 * build it has, so a name is added only when every supported build has it.
 */
export const APP_ALERT_TEMPLATES: readonly string[] = [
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
];

export function sealedAlertTemplate(eventType: string): string {
  return APP_ALERT_TEMPLATES.includes(eventType)
    ? eventType
    : GENERIC_ALERT_TEMPLATE;
}
