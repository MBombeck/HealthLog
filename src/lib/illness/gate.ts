/**
 * Illness / condition-journal feature gate (v1.18.1).
 *
 * The illness journal is a standard optional module (default-on, opt-out)
 * and resolves its enabled-state through the module foundation — there is
 * no per-domain profile row and no second source of truth. `isIllnessEnabled`
 * and the `requireIllnessEnabled` 403 guard both delegate to the module
 * gate's `isModuleEnabled(userId, "illness")`, which reads the disabled
 * allowlist (`modulePreferencesJson.illness !== false`) AND the operator
 * server-wide availability. This mirrors `src/lib/cycle/gate.ts` so every
 * `/api/illness/*` route gates identically.
 */
import { isModuleEnabled, requireModuleEnabled } from "@/lib/modules/gate";

/** Wire `errorCode` the iOS retry classifier branches on. */
export const ILLNESS_DISABLED_ERROR_CODE = "illness.disabled";

/**
 * Fully-resolved illness availability for an account: the per-user opt-out
 * AND the operator server-wide kill-switch, via the module foundation.
 */
export function isIllnessEnabled(userId: string): Promise<boolean> {
  return isModuleEnabled(userId, "illness");
}

/**
 * Route-guard outcome: a clear pass or a ready 403 envelope to return
 * verbatim — mirrors `CycleGateResult`.
 */
export type IllnessGateResult =
  { enabled: true } | { enabled: false; response: Response };

/**
 * Enforce the gate for an `/api/illness/*` route. Returns a 403
 * `illness.disabled` envelope when the account has turned the module off
 * (or the operator turned it off server-wide) — even with a valid Bearer
 * token. Delegates to `requireModuleEnabled` with the illness-specific
 * `errorCode` shipped clients branch on; `meta.module` is `"illness"`.
 */
export async function requireIllnessEnabled(
  userId: string,
): Promise<IllnessGateResult> {
  return requireModuleEnabled(userId, "illness", {
    errorCode: ILLNESS_DISABLED_ERROR_CODE,
    message: "Illness journal is not enabled",
  });
}
