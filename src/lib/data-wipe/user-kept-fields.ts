/**
 * `User` columns the wipe leaves alone, each with the reason. Same contract as
 * `WIPE_EXEMPT` in `./wipe-plan.ts`: sign-in, identity, and how the interface is rendered.
 */
export const USER_KEPT_FIELDS: Readonly<Record<string, string>> = {
  fitbitClientIdEncrypted:
    "the removed Fitbit integration's, emptied by migration 0503 and kept one release for rollback safety; nothing in this release reads or writes it, and the next minor drops it",
  fitbitClientSecretEncrypted:
    "the removed Fitbit integration's, emptied by migration 0503 and kept one release for rollback safety; nothing in this release reads or writes it, and the next minor drops it",
  id: "the account's primary key",
  username: "the account's sign-in identity",
  email: "the account's sign-in identity and recovery address",
  passwordHash: "a sign-in credential — the account password",
  role: "the account's authorisation level, set by the operator",
  oidcIssuer: "a sign-in credential — the external identity binding",
  oidcSub: "a sign-in credential — the external identity binding",
  createdAt: "when the account was created; the account is preserved",
  environmentActiveHomeId:
    "a foreign key onto EnvironmentHome with ON DELETE SET NULL: the wipe deletes every saved home, which empties it",
  updatedAt: "row bookkeeping maintained by Prisma",
  dashboardWidgetsRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  insightsLayoutRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  medicationListLayoutRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  moodTagLayoutRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  modulePreferencesRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  notificationPrefsRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  coachPrefsRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  healthScoreConfigRevisedAt:
    "lock-token bookkeeping the database moves itself when the wipe resets the document (migration 0554)",
  managedProfileAt:
    "whether this record is one somebody else runs — account shape, not record content. Clearing it would strip the guardian's reach from a record that has no credentials of its own, leaving an account nobody can open, administer or delete. Emptying a record is not emancipating the person in it.",
  totpSecretEncrypted: "a second-factor credential",
  totpConfirmedAt: "second-factor enrolment state",
  totpLastStep:
    "second-factor replay guard; clearing it re-opens a replay window",
  mfaEnforced: "the operator's per-account second-factor policy",
  ssoSecondFactor:
    "how sign-in asks for the second factor after single sign-on; sign-in state, not record content",
  ssoSecondFactorAskedAt:
    "when the single sign-on second-factor question was shown; sign-in state",
  passkeyUpgradeNudgeDismissed:
    "an interface nudge the person already dismissed",
  adminNoticesDismissed:
    "one-time admin notices this admin already dismissed; interface state, not record content",
  walletRelayHintDismissed:
    "the Wallet relay prompt the person already dismissed; interface state, not record content",
  walletReadyPushDismissed:
    "the person's no to the Wallet ready push; a notification preference, not record content",
  dismissedHints:
    "one-time hints the person already put away; interface state, not record content",
  timezone: "an interface preference — how dates and times are rendered",
  locale: "an interface preference — which language the interface speaks",
  unitPreference: "an interface preference — metric or imperial rendering",
  timeFormat: "an interface preference — 12- or 24-hour rendering",
  dateFormat: "an interface preference — date-order rendering",
  weekStart: "an interface preference — the first day of the week",
  glucoseUnit: "an interface preference — mg/dL or mmol/L rendering",
  medicineRegistry:
    "an interface preference — which official registry the leaflet search opens, not record content",
  showNavCounts:
    "an interface preference — whether the navigation shows its counts, not record content",
  disclaimerAcknowledgedAt:
    "the account's acknowledgement of the medical disclaimer, which is about the app and not about the record",
  disclaimerAcknowledgedVersion:
    "the version of the medical disclaimer the account acknowledged",
  documentQuotaBytes:
    "a per-account storage quota set by the operator, not by the person",
  syncResetAt:
    "sync bookkeeping, not record content: the wipe sets it to its own time rather than clearing it, so a paired client's delta cursor from before the wipe is refused and the client starts over",
  deletionRequestedAt:
    "the account's deletion lifecycle, not record content; an account pending deletion is locked and cannot ask for a wipe, so this is null whenever one runs",
  deletionPurgeAt:
    "the account's deletion lifecycle, not record content; null whenever a wipe runs, for the same reason",
  deletionRequestedById:
    "the account's deletion lifecycle, not record content; null whenever a wipe runs, for the same reason",
};
