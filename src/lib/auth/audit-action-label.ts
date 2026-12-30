/**
 * The words for account and sign-in audit actions: one map behind Settings,
 * Security and the admin's sign-in overview, so the same event reads the same
 * on both.
 */
const ACTION_LABEL_KEYS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    "auth.register": "admin.authRegister",
    // A managed profile taken over by its person (#959).
    "auth.claim": "admin.authClaim",
    "auth.login": "admin.authLogin",
    "auth.login.passkey": "admin.authLoginPasskey",
    "auth.login.password": "admin.authLoginPassword",
    "auth.login.new_device": "settings.security.action.newDevice",
    "auth.login.failed": "settings.security.action.loginFailed",
    "auth.logout": "admin.authLogout",
    "auth.passkey.register": "admin.authPasskeyRegister",
    "auth.passkey.delete": "admin.authPasskeyDelete",
    "auth.password.change": "settings.security.action.passwordChange",
    "auth.session.revoke": "settings.security.action.sessionRevoke",
    "auth.mfa.sso_choice.provider": "settings.security.action.ssoFactorOff",
    "auth.mfa.sso_choice.app": "settings.security.action.ssoFactorOn",
    "auth.token.autoissue.native": "admin.authTokenAutoissueNative",
    "auth.token.refresh": "admin.authTokenRefresh",
    "auth.token.revoke": "admin.authTokenRevoke",
    "user.account.delete": "settings.security.action.accountDelete",
    "user.data.clear": "settings.security.action.dataClear",
  }),
);

/** The actions the map names. */
export const NAMED_AUDIT_ACTIONS = [...ACTION_LABEL_KEYS.keys()];

/** The label of an action the map names, or null. */
export function auditActionLabelKey(action: string): string | null {
  return ACTION_LABEL_KEYS.get(action) ?? null;
}

/**
 * An action as the operator reads it: its name, or the action itself. The log
 * holds about a hundred kinds across four families; one shared word for the
 * unnamed ones would make them impossible to tell apart, in a row as in the
 * filter.
 */
export function auditActionText(
  action: string,
  t: (key: string) => string,
): string {
  const key = auditActionLabelKey(action);
  return key ? t(key) : action;
}

/**
 * An action as the account's owner reads it in their own security feed:
 * always words, a coarser one when the action itself has no name.
 */
export function securityEventLabelKey(action: string): string {
  const named = auditActionLabelKey(action);
  if (named) return named;
  if (action.startsWith("auth.login")) return "settings.security.action.login";
  if (action.startsWith("auth.password"))
    return "settings.security.action.passwordChange";
  if (action.startsWith("auth.mfa")) return "settings.security.action.mfa";
  if (action.startsWith("auth.session"))
    return "settings.security.action.sessionRevoke";
  if (action.startsWith("auth.token") || action.startsWith("auth.bearer"))
    return "settings.security.action.token";
  if (action.includes("export")) return "settings.security.action.export";
  return "settings.security.action.other";
}
