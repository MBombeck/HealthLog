/**
 * Which tokens may live without an expiry date (#2346).
 *
 * A token pasted into something that runs unattended for years may have no
 * end, so the readings do not stop on a day nobody remembers. That is only
 * acceptable while whoever finds the token learns nothing from it and can
 * replace or remove only what came in through a token, never what the person
 * or a phone recorded. The list names the scopes a person mints for an
 * integration:
 *
 *   - `measurements:write`: adds readings, day totals and meals. It can
 *     correct those a token sent, and delete such a meal;
 *   - `workouts:write`: adds workouts, and what one a token sent was missing;
 *   - `documents:write`: adds files. It can ask whether a source id it names
 *     is already stored, and never sees a title, a list or a file;
 *   - `environment:home:activate`: switches between saved homes by id and
 *     cannot list them;
 *   - `medication:ingest` with `medication:<id>:ingest`: records a dose of
 *     one medication. These have never had an expiry.
 *
 * Everything else expires: `*` (what a sign-in mints), `health:read` and
 * `health:write` (MCP), `fhir:read`, and `health-connect:write`, whose app
 * moves its own expiry out with every sync. A scope that is not named here
 * must expire, so a new one starts on the strict side.
 *
 * Asked twice: `issueApiToken` refuses to mint outside this list, and
 * `isTokenExpired` reads a missing date on any other token as expired.
 */
import { ENVIRONMENT_HOME_ACTIVATE_SCOPE } from "@/lib/environment/scopes";
import { DOCUMENTS_WRITE_SCOPE } from "@/lib/documents/scopes";
import { MEASUREMENTS_WRITE_SCOPE } from "@/lib/measurements/scopes";
import { WORKOUTS_WRITE_SCOPE } from "@/lib/workouts/scopes";

const LASTING_SCOPES: ReadonlySet<string> = new Set([
  MEASUREMENTS_WRITE_SCOPE,
  WORKOUTS_WRITE_SCOPE,
  DOCUMENTS_WRITE_SCOPE,
  ENVIRONMENT_HOME_ACTIVATE_SCOPE,
  "medication:ingest",
]);

const MEDICATION_INGEST_SCOPE = /^medication:[^:]+:ingest$/;

/** True only when every scope the token holds may outlive any date. */
export function mayLackExpiry(permissions: readonly string[]): boolean {
  return (
    permissions.length > 0 &&
    permissions.every(
      (scope) =>
        LASTING_SCOPES.has(scope) || MEDICATION_INGEST_SCOPE.test(scope),
    )
  );
}
