/**
 * The one answer a switched-off module gives.
 *
 * Every refusal because a module is off goes through `moduleDisabledResponse`:
 * 403, a `meta.errorCode` from the module-disabled family, and
 * `meta.module` naming the module. A client reads `meta.module` and drops
 * the surface without retrying; it no longer has to know which code a given
 * domain happens to use.
 *
 * The domain codes (`cycle.disabled`, `illness.disabled`, `seizures.disabled`,
 * and the notification action's `notification.action.module_disabled`) predate
 * this helper and stay on the wire, because shipped clients branch on them.
 * They are passed in as `errorCode`; the shape around them is fixed here.
 * Everything else answers `module.disabled`.
 *
 * Kept free of database and request imports so the domain gates can use it
 * while their tests mock `@/lib/modules/gate` wholesale.
 * `src/__tests__/module-disabled-shape-guard.test.ts` holds every guard to it.
 */
import { apiError } from "@/lib/api-response";
import type { ModuleKey } from "./registry";

/** Wire `errorCode` the iOS retry classifier branches on. */
export const MODULE_DISABLED_ERROR_CODE = "module.disabled";

export interface ModuleDisabledOptions {
  /** A domain's historical code; `module.disabled` when absent. */
  errorCode?: string;
  /** Human-readable message; a generic one when absent. */
  message?: string;
}

/** 403 for a module the record (or the operator) has switched off. */
export function moduleDisabledResponse(
  moduleKey: ModuleKey,
  options: ModuleDisabledOptions = {},
): Response {
  return apiError(
    options.message ?? `Module "${moduleKey}" is not enabled`,
    403,
    {
      errorCode: options.errorCode ?? MODULE_DISABLED_ERROR_CODE,
      module: moduleKey,
    },
  );
}
