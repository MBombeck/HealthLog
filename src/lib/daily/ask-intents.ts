/**
 * The action intents and constants of the asks (`asks.ts`), in a leaf
 * module the ask card and the settings can import without the server-side
 * policy and its imports.
 */
/** Action intents only an ask carries. */
export const ASK_INTENT = {
  /** `dose.snooze:<medicationId>`: the medication's own snooze. */
  doseSnooze: "dose.snooze",
  /** Answers the relay question with yes (opens its confirmations). */
  relayYes: "relay.yes",
  /** Answers the relay question with no, for the whole server. */
  relayNo: "relay.no",
  /** Opens the server setup. */
  setupOpen: "admin.setup.open",
  /**
   * `ask.later:<dismissKey>`: sets the ask aside for the rest of the local
   * day, through the dismiss ledger (`POST /api/daily/digest/dismiss` with
   * the key). The key names the day, so the ask returns tomorrow.
   */
  later: "ask.later",
  /**
   * Opens the emergency card's Wallet section to add the pass; the ask's
   * `href` is the web's page, the app opens its own add flow.
   */
  walletAdd: "emergency_wallet.add",
  /**
   * Rates last night (`sleep_rating`): the web opens the five levels in a
   * sheet, the app its own; either writes `PUT /api/sleep/rating`.
   */
  sleepRate: "sleep.rate",
  /**
   * Starts the guided blood pressure week; the ask's `href` is the web's
   * page, the app opens its own start.
   */
  bpWeekStart: "bp_week.start",
} as const;

/**
 * The medication id a dose item key names (`dose_window:<id>:<dueAt>`, see
 * `doseWindowItemKey`). Here, not in `asks.ts`, so the ask card can name the
 * dose's medication when it opens the intake sheet.
 */
export function doseMedicationId(itemKey: string | undefined): string | null {
  if (!itemKey?.startsWith("dose_window:")) return null;
  const id = itemKey.split(":")[1];
  return id && id !== "-" ? id : null;
}

/** The dismiss-ledger namespace of a "later" on an ask. */
export const ASK_LATER_KEY_PREFIX = "ask-later";

/** `ask-later:<localDay>:<itemKey>`: one ask set aside for one local day. */
export function askLaterKey(localDay: string, itemKey: string): string {
  return `${ASK_LATER_KEY_PREFIX}:${localDay}:${itemKey}`;
}

/**
 * The emergency-wallet ask's item key, and the dismiss-ledger key that holds
 * it back for good: a "no" (a dismiss under this key) or a pass made (`POST
 * /api/emergency-card/wallet/apple` writes the same row) ends the offer. Its
 * "Later" is a day's later (`askLaterKey`) that holds for
 * `EMERGENCY_WALLET_LATER_DAYS`, after which the offer comes back.
 */
export const EMERGENCY_WALLET_ASK_KEY = "emergency_wallet:offer";

/**
 * How many local days, the day of the answer included, a "Later" on the
 * Wallet offer holds it back. A no is respected for good; a later is not a
 * no, so the offer is made again a week on.
 */
export const EMERGENCY_WALLET_LATER_DAYS = 7;

/**
 * `bp_week_offer:<id of the notification>`: the blood pressure week offer. A
 * dismiss under it is a no, and holds for `BP_WEEK_OFFER_NO_DAYS` days
 * whatever the id.
 */
export const BP_WEEK_OFFER_KEY_PREFIX = "bp_week_offer:";

/** Dismiss-ledger keys that set an ask aside for good, not for a day. */
export const ASK_SET_ASIDE_KEYS: readonly string[] = [EMERGENCY_WALLET_ASK_KEY];

/**
 * The categories a person may switch off for the start page (Settings ›
 * Dashboard). Everything else that asks is mandatory: a dose past its time
 * (the safety tier) and the admin's setup and consent questions.
 * `feature_offer` is no rail kind: it is the switch of the asks that offer
 * a feature the person has not used yet (`FEATURE_ASK_KINDS` in `asks.ts`).
 * `sleep_rating` asks for a rating of last night once it is in.
 */
export const OPTIONAL_ASK_KINDS = [
  "dose_window",
  "preventive_care",
  "upcoming_visit",
  "coach_checkin",
  "sync_issue",
  "feature_offer",
  "sleep_rating",
] as const;
