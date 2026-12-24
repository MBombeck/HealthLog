/**
 * A short, translated name for every account and sign-in audit action. The one
 * map behind Settings, Security and the admin's sign-in overview, so neither
 * shows a raw action code.
 */
export function auditActionLabelKey(action: string): string {
  if (action === "auth.login.new_device")
    return "settings.security.action.newDevice";
  if (action === "auth.login.failed")
    return "settings.security.action.loginFailed";
  // v1.42 (#959) — claiming a managed profile is the account's first sign-in.
  if (
    action.startsWith("auth.login") ||
    action === "auth.register" ||
    action === "auth.claim"
  )
    return "settings.security.action.login";
  if (action.startsWith("auth.password"))
    return "settings.security.action.passwordChange";
  if (action === "auth.mfa.sso_choice.provider")
    return "settings.security.action.ssoFactorOff";
  if (action === "auth.mfa.sso_choice.app")
    return "settings.security.action.ssoFactorOn";
  if (action.startsWith("auth.mfa")) return "settings.security.action.mfa";
  if (action.startsWith("auth.session"))
    return "settings.security.action.sessionRevoke";
  if (action.startsWith("auth.token") || action.startsWith("auth.bearer"))
    return "settings.security.action.token";
  if (action === "user.account.delete")
    return "settings.security.action.accountDelete";
  if (action === "user.data.clear") return "settings.security.action.dataClear";
  if (action.includes("export")) return "settings.security.action.export";
  return "settings.security.action.other";
}
