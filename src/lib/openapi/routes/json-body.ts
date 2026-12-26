/**
 * The refusals of the shared JSON body reader, on every operation that uses it.
 *
 * `safeJson` (and `parseJsonBody`, which wraps it) answers before a schema is
 * looked at: 415 for a content type that is not JSON, 413 past the route's
 * size cap, 400 for a body that does not parse. Some two hundred operations
 * send the three and only a few listed them. They are added to the assembled
 * table, so a new route with a JSON body lists them without being told to; a
 * status an operation describes itself is kept.
 *
 * {@link OWN_BODY_READER} names the operations that document a JSON body and
 * read it some other way (an optional body, a capped read of their own).
 * `openapi-status-coverage.test.ts` reads every handler and fails when that
 * table and the code disagree in either direction.
 */
import { errorEnvelope } from "./shared";

type Method = "get" | "put" | "post" | "patch" | "delete";

const OWN_BODY_READER: Readonly<Record<string, readonly Method[]>> = {
  "/api/admin/backups/upload": ["post"],
  "/api/admin/backups/{id}/restore": ["post"],
  "/api/admin/maintenance/measurements": ["post"],
  "/api/auth/me/coach-prefs": ["put"],
  "/api/auth/me/cycle-prefs": ["patch"],
  "/api/auth/me/disable-coach": ["patch"],
  "/api/auth/me/health-score-config": ["patch"],
  "/api/auth/me/mfa/totp/setup": ["post"],
  "/api/auth/me/mfa/webauthn/register/options": ["post"],
  "/api/auth/me/modules": ["patch"],
  "/api/auth/me/notification-prefs": ["patch"],
  "/api/auth/me/report-selection": ["put"],
  "/api/auth/me/source-priority": ["put"],
  "/api/google-health/sync": ["post"],
  "/api/insights/chat": ["post"],
  "/api/insights/pregenerate": ["post"],
  "/api/integrations/google-health/test": ["post"],
  "/api/medications/intake/dose-history-import": ["post"],
  "/api/medications/{id}/api-endpoint": ["put"],
  "/api/notifications/preferences": ["put"],
  "/api/notifications/status": ["post"],
  "/api/notifications/web-push": ["post", "delete"],
  "/api/settings/account": ["delete"],
  "/api/settings/data": ["delete"],
  "/api/user/thresholds": ["delete"],
  "/api/whoop/sync": ["post"],
  "/api/withings/sync": ["post"],
};

function refusal(description: string) {
  return {
    description,
    content: { "application/json": { schema: errorEnvelope } },
  };
}

const JSON_BODY_REFUSALS = {
  "400": refusal("The body could not be read or is not valid JSON."),
  "413": refusal("The body is larger than this route accepts."),
  "415": refusal("The `Content-Type` is not `application/json`."),
};

/** Whether the contract says this operation reads its JSON body itself. */
export function readsOwnBody(path: string, method: string): boolean {
  return OWN_BODY_READER[path]?.includes(method as Method) ?? false;
}

export function withJsonBodyRefusals<T extends Record<string, unknown>>(
  paths: T,
): T {
  const out: Record<string, unknown> = {};
  for (const [path, item] of Object.entries(paths)) {
    if (typeof item !== "object" || item === null) {
      out[path] = item;
      continue;
    }
    const next: Record<string, unknown> = { ...item };
    for (const method of ["get", "put", "post", "patch", "delete"] as const) {
      const op = next[method] as
        | {
            requestBody?: { content?: Record<string, unknown> };
            responses?: Record<string, unknown>;
          }
        | undefined;
      if (!op?.requestBody?.content?.["application/json"]) continue;
      if (readsOwnBody(path, method)) continue;
      next[method] = {
        ...op,
        responses: { ...JSON_BODY_REFUSALS, ...op.responses },
      };
    }
    out[path] = next;
  }
  return out as T;
}
