/**
 * The two reads the ask policy (`asks.ts`) needs beyond the digest's own
 * inputs: which of today's dose candidates are held by a running snooze, and
 * which admin question is open for this admin. Both fail soft: an ask is
 * never worth a failed digest.
 */
import type { SessionUser } from "@/lib/auth/session-user";
import { prisma } from "@/lib/db";
import { readServerSetupState } from "@/lib/admin/server-setup-store";
import type { AdminAskKind, DailyAsk } from "@/lib/daily/asks";
import {
  ASK_SET_ASIDE_KEYS,
  askLaterKey,
  doseMedicationId,
  EMERGENCY_WALLET_ASK_KEY,
  EMERGENCY_WALLET_LATER_DAYS,
} from "@/lib/daily/ask-intents";
import {
  emergencyCardHasHealthItems,
  loadEmergencyCard,
} from "@/lib/emergency-card/card-data";
import {
  isHttpsOrigin,
  resolveEmergencyWalletApple,
} from "@/lib/emergency-card/wallet-pass/availability";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { readSleepRatings } from "@/lib/sleep/rating";
import {
  SLEEP_ASK_PAUSE_DAYS,
  sleepAskPaused,
  sleepAskShownKey,
  sleepRatingAskKey,
} from "@/lib/daily/sleep-rating-ask";
import { readBpWeekOffer } from "@/lib/daily/bp-week-ask";
import { doseWindowItemKey } from "@/lib/daily/priority-item-key";
import type { MedsTodayBlock } from "@/lib/dashboard/meds-today";
import { annotate } from "@/lib/logging/context";
import { TRACKED_INTAKE_WHERE } from "@/lib/medications/intake-tracking";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedgers,
} from "@/lib/medications/dose-state/ledger";
import { shownDeliveryForm } from "@/lib/medications/delivery-form";
import { TOPICAL_TERM } from "@/lib/medications/dose-state/terms";
import { OVERDUE_LOOKBACK_MS } from "@/lib/medications/scheduling/next-due";
import {
  SNOOZE_ANCHOR_INCLUDE,
  slotsHeldBySnooze,
  snoozableDoses,
  snoozeAnchor,
} from "@/lib/medications/snooze-scope";
import { NOT_MERGED_AWAY } from "@/lib/medications/merge/not-merged";

/**
 * The admin question the start-page notice names: the unfinished server
 * setup first, else the undecided push relay. Null once the admin set the
 * notice aside.
 */
async function readAdminAsk(userId: string): Promise<AdminAskKind | null> {
  const state = await readServerSetupState(userId);
  if (!state.offered || !state.noticePending) return null;
  if (state.completedAt === null) return "server_setup";
  // 1.50 — "Not now" in the setup's relay step is an answer for the
  // dashboard: the question stays on the admin start page and in Admin ›
  // Setup, and does not come back here.
  const relayStep = state.steps.find((step) => step.id === "relay");
  return relayStep?.status === "skipped" ? null : "push_relay";
}

/**
 * The dose item keys whose snooze is running, by the rule the today list and
 * the reminder worker share (`snooze-scope.ts`), and which of these
 * medications are applied to the skin. One indexed read on almost every day.
 */
async function readDueDoseNotes(
  userId: string,
  userTz: string,
  medsToday: MedsTodayBlock,
  now: Date,
): Promise<{ keys: Set<string>; topicalIds: Set<string> }> {
  const keys = new Set<string>();
  const topicalIds = new Set<string>();
  const candidates = medsToday.dueCandidates ?? [];
  if (candidates.length === 0) return { keys, topicalIds };
  // The bare rows first: no snooze runs on almost every day, and the full
  // read below fans out into a statement per relation.
  const due = await prisma.medication.findMany({
    where: {
      userId,
      id: { in: candidates.map((c) => c.medicationId) },
      ...TRACKED_INTAKE_WHERE,
      ...NOT_MERGED_AWAY,
    },
    select: {
      id: true,
      snoozedUntil: true,
      deliveryForm: true,
      appliedToSkin: true,
    },
  });
  for (const row of due) {
    if (shownDeliveryForm(row) === "TOPICAL") topicalIds.add(row.id);
  }
  const snoozedIds = due
    .filter((row) => row.snoozedUntil !== null && row.snoozedUntil > now)
    .map((row) => row.id);
  if (snoozedIds.length === 0) return { keys, topicalIds };
  const snoozed = await prisma.medication.findMany({
    where: { userId, id: { in: snoozedIds }, ...NOT_MERGED_AWAY },
    include: { ...DOSE_LEDGER_MEDICATION_INCLUDE, ...SNOOZE_ANCHOR_INCLUDE },
  });
  // The candidate alone cannot say whether it is the dose the snooze
  // answered; the medication's doses around it can.
  const ledgers = await loadDoseLedgers({
    userId,
    userTz,
    now,
    ledgers: snoozed.map((medication) => ({
      medication,
      from: new Date(now.getTime() - OVERDUE_LOOKBACK_MS),
      to: new Date(now.getTime() + OVERDUE_LOOKBACK_MS),
    })),
  });
  for (const medication of snoozed) {
    const held = slotsHeldBySnooze({
      snoozedUntil: medication.snoozedUntil,
      snoozedAt: snoozeAnchor(medication),
      doses: snoozableDoses(ledgers.get(medication.id)),
      now,
    });
    for (const candidate of candidates) {
      if (candidate.medicationId !== medication.id) continue;
      const slot = new Date(candidate.dueAt);
      if (Number.isNaN(slot.getTime())) continue;
      if (held.has(slot.getTime())) {
        keys.add(doseWindowItemKey(candidate.medicationId, candidate.dueAt));
      }
    }
  }
  return { keys, topicalIds };
}

/**
 * The digest input fields the asks read. The admin question only when the
 * caller passed `adminAsks` (a browser session on its own record, where the
 * cookie-only answers can be given) and the reader is an admin.
 */
/**
 * The asks set aside today ("Later"), as their item keys: the dismiss
 * ledger rows `ask-later:<today>:<itemKey>`. Yesterday's rows no longer
 * match, so a "later" lasts for the rest of the local day; the Wallet
 * offer's later holds for `EMERGENCY_WALLET_LATER_DAYS` days, so its rows
 * from the days before count too. The same statement reads the sleep
 * question's "Later" of the last `SLEEP_ASK_PAUSE_DAYS` days and the mornings
 * it was put, which decide whether it rests (`sleepAskPaused`):
 * `sleepLaterDays` and `sleepShownDays`, today included.
 */
async function readAskLaterKeys(
  userId: string,
  today: string,
): Promise<{
  keys: string[];
  sleepLaterDays: string[];
  sleepShownDays: string[];
}> {
  const prefix = askLaterKey(today, "");
  const walletLaterKeys = Array.from(
    { length: EMERGENCY_WALLET_LATER_DAYS - 1 },
    (_, i) =>
      askLaterKey(shiftDateKey(today, -(i + 1)), EMERGENCY_WALLET_ASK_KEY),
  );
  const sleepLaterByKey = new Map(
    Array.from({ length: SLEEP_ASK_PAUSE_DAYS }, (_, i) => {
      const day = shiftDateKey(today, -i);
      return [askLaterKey(day, sleepRatingAskKey(day)), day] as const;
    }),
  );
  const sleepShownByKey = new Map(
    [...sleepLaterByKey.values()].map((day) => [sleepAskShownKey(day), day]),
  );
  const rows = await prisma.dismissedPriorityItem.findMany({
    where: {
      userId,
      OR: [
        { itemKey: { startsWith: prefix } },
        // The asks set aside for good name no day (`ASK_SET_ASIDE_KEYS`).
        {
          itemKey: {
            in: [
              ...ASK_SET_ASIDE_KEYS,
              ...walletLaterKeys,
              ...sleepLaterByKey.keys(),
              ...sleepShownByKey.keys(),
            ],
          },
        },
      ],
    },
    select: { itemKey: true },
  });
  const keys: string[] = [];
  const sleepLaterDays: string[] = [];
  const sleepShownDays: string[] = [];
  for (const { itemKey } of rows) {
    const shownDay = sleepShownByKey.get(itemKey);
    if (shownDay !== undefined) {
      sleepShownDays.push(shownDay);
      continue;
    }
    const sleepDay = sleepLaterByKey.get(itemKey);
    if (sleepDay !== undefined) sleepLaterDays.push(sleepDay);
    if (itemKey.startsWith(prefix)) keys.push(itemKey.slice(prefix.length));
    else if (walletLaterKeys.includes(itemKey)) {
      keys.push(EMERGENCY_WALLET_ASK_KEY);
    } else if (sleepDay === undefined) keys.push(itemKey);
  }
  return { keys, sleepLaterDays, sleepShownDays };
}

/**
 * Notes that the digest put the sleep question this morning, once a day
 * (`sleepAskShownKey`), so that a morning it is left unanswered counts like
 * a "Later" (`sleepAskPaused`). Bookkeeping: a failed write costs the next
 * morning's count, never the digest.
 */
export async function recordSleepAskShown(
  userId: string,
  day: string,
): Promise<void> {
  try {
    await prisma.dismissedPriorityItem.createMany({
      data: [{ userId, itemKey: sleepAskShownKey(day) }],
      skipDuplicates: true,
    });
  } catch {
    annotate({ meta: { daily_digest_sleep_ask_shown_failed: true } });
  }
}

/**
 * Whether the start page offers the reader's emergency card for Wallet,
 * cheapest read first: the offer was not set aside (`heldKeys`, the dismiss
 * ledger, where a pass made writes the same key), the origin is https, no
 * pass was ever made for this record, Wallet is `available` here (the
 * resolution `/api/auth/me` publishes), and the card holds something beyond
 * the name and the date of birth.
 */
async function readEmergencyWalletAsk(
  user: SessionUser,
  origin: string,
  heldKeys: ReadonlySet<string>,
  now: Date,
): Promise<boolean> {
  if (heldKeys.has(EMERGENCY_WALLET_ASK_KEY)) return false;
  // No pass is made off https; known without a read.
  if (!isHttpsOrigin(origin)) return false;
  if ((await prisma.walletPass.count({ where: { userId: user.id } })) > 0) {
    return false;
  }
  const apple = await resolveEmergencyWalletApple({
    recordUserId: user.id,
    allowed: true,
    origin,
    // The state, not who may press the button: that is the card page's.
    authMethod: "cookie",
    callerIsAdmin: user.role === "ADMIN",
    relayHintDismissed: false,
    pass: null,
    now,
  });
  if (apple.state !== "available") return false;
  const card = await loadEmergencyCard(user.id, userDayKey(now, user.timezone));
  return emergencyCardHasHealthItems(card);
}

/**
 * Whether the sleep question is open today: today's night is not rated and
 * the question does not rest (`sleepAskPaused`), from the ratings of the
 * last two weeks and the question's own "Later" and shown rows
 * (`readAskLaterKeys`).
 * Whether last night is in at all is the digest's (`sleepRatingAskFor`).
 */
async function readSleepAskOpen(
  userId: string,
  today: string,
  laterDays: string[],
  shownDays: string[],
): Promise<boolean> {
  const days = Array.from({ length: SLEEP_ASK_PAUSE_DAYS }, (_, i) =>
    shiftDateKey(today, -i),
  );
  const ratings = await readSleepRatings(userId, days);
  if (ratings.has(today)) return false;
  return !sleepAskPaused({
    today,
    laterDays,
    shownDays,
    ratedDays: [...ratings.keys()],
  });
}

/** Which asks the request may put to this reader. */
export interface AskReaderOptions {
  /** Ask the admin question; a browser session on its own record only. */
  adminAsks?: boolean;
  /** The origin reached, on the reader's own record: the Wallet ask's. */
  walletOrigin?: string | null;
  /** The sleep question may be put to this reader (`offersSleepAsk`). */
  sleepAsk?: boolean;
  /** The blood pressure week may be offered (`offersBpWeekAsk`). */
  bpWeekAsk?: boolean;
  /** A cream's dose reads "Apply" (`wordTopicalAsks`); a browser only. */
  topicalVerb?: boolean;
}

/** What the ask reads noted for the step after the build (`digest-built.ts`). */
export interface AskNotes {
  /** The question was already put today (`recordSleepAskShown`). */
  sleepAskShownToday: boolean;
  /** Medications applied to the skin among the due doses; empty for an app. */
  topicalMedicationIds: ReadonlySet<string>;
}

/**
 * The dose asks of medications applied to the skin, worded "Apply". For the
 * web only (`topicalVerb`): a released app resolves the label key itself and
 * does not know this one.
 */
export function wordTopicalAsks(
  asks: DailyAsk[],
  topicalMedicationIds: ReadonlySet<string>,
): void {
  for (const ask of asks) {
    const id = doseMedicationId(ask.itemKey);
    if (id === null || !topicalMedicationIds.has(id)) continue;
    for (const action of ask.actions) {
      action.labelKey = TOPICAL_TERM[action.labelKey] ?? action.labelKey;
    }
  }
}

/**
 * `lastNightIn`: last night is in (`lastNight.sleep`), the one case the sleep
 * question can be asked, so the ratings are read only then.
 */
export async function readAskInputs(
  user: SessionUser,
  medsToday: MedsTodayBlock,
  now: Date,
  options: AskReaderOptions,
  lastNightIn = false,
): Promise<{
  adminAsk: AdminAskKind | null;
  snoozedDoseItemKeys: Set<string>;
  emergencyWalletAsk: boolean;
  bpWeekOffer: string | null;
  sleepAskOpen: boolean;
  noted: AskNotes;
}> {
  const today = userDayKey(now, user.timezone);
  const [dueDoses, adminAsk, laters, bpWeekOffer] = await Promise.all([
    readDueDoseNotes(user.id, user.timezone, medsToday, now).catch(() => ({
      keys: new Set<string>(),
      topicalIds: new Set<string>(),
    })),
    options.adminAsks && user.role === "ADMIN"
      ? readAdminAsk(user.id).catch(() => null)
      : Promise.resolve(null),
    readAskLaterKeys(user.id, today).catch(() => null),
    options.bpWeekAsk
      ? readBpWeekOffer(user.id, now).catch(() => null)
      : Promise.resolve(null),
  ]);
  const snoozedDoseItemKeys = dueDoses.keys;
  const laterKeys = laters?.keys ?? null;
  for (const key of laterKeys ?? []) snoozedDoseItemKeys.add(key);
  // Without the ledger a "Later" cannot be told, and a failed read asks
  // nothing: a rated night asked again is worse than an ask that waits for
  // the next read. Set aside today, it is not asked either way.
  const sleepAskOpen =
    options.sleepAsk &&
    lastNightIn &&
    laters &&
    !snoozedDoseItemKeys.has(sleepRatingAskKey(today))
      ? await readSleepAskOpen(
          user.id,
          today,
          laters.sleepLaterDays,
          laters.sleepShownDays,
        ).catch(() => false)
      : false;
  // Unknown without the ledger: taken as noted, so nothing is written.
  const sleepAskShownToday = laters?.sleepShownDays.includes(today) ?? true;
  // Without the ledger a no or a recent "Later" cannot be told, so the
  // offer waits rather than come back.
  const emergencyWalletAsk =
    options.walletOrigin && laterKeys
      ? await readEmergencyWalletAsk(
          user,
          options.walletOrigin,
          snoozedDoseItemKeys,
          now,
        ).catch(() => false)
      : false;
  annotate({
    meta: {
      daily_digest_admin_ask: adminAsk,
      daily_digest_held_asks: snoozedDoseItemKeys.size,
      daily_digest_wallet_ask: emergencyWalletAsk,
      daily_digest_bp_week_ask: bpWeekOffer !== null,
      daily_digest_sleep_ask_open: sleepAskOpen,
    },
  });
  return {
    adminAsk,
    snoozedDoseItemKeys,
    emergencyWalletAsk,
    bpWeekOffer,
    sleepAskOpen,
    noted: {
      sleepAskShownToday,
      topicalMedicationIds: options.topicalVerb
        ? dueDoses.topicalIds
        : new Set(),
    },
  };
}
