/**
 * The Wallet offer for the emergency card (`emergency_wallet`), apart from
 * the policy in `asks.ts`, which ranks it and holds it to its switch.
 */
import {
  ASK_INTENT,
  askLaterKey,
  EMERGENCY_WALLET_ASK_KEY,
} from "@/lib/daily/ask-intents";
import type { DailyAsk } from "@/lib/daily/asks";
import { WALLET_CREATE_PATH } from "@/lib/emergency-card/wallet-pass/constants";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/**
 * The Wallet offer: Add opens its Wallet section (web `href`, app flow); Later
 * holds it back `EMERGENCY_WALLET_LATER_DAYS` days; a pass or a no ends it.
 */
export function buildEmergencyWalletAsk(t: Translate, day: string): DailyAsk {
  return {
    kind: "emergency_wallet",
    tier: "due",
    itemKey: EMERGENCY_WALLET_ASK_KEY,
    title: t("daily.ask.walletTitle"),
    body: t("daily.ask.walletMeta"),
    subject: null,
    actions: [
      {
        labelKey: "daily.action.add",
        intent: ASK_INTENT.walletAdd,
        href: WALLET_CREATE_PATH,
      },
      {
        labelKey: "daily.action.later",
        intent: `${ASK_INTENT.later}:${askLaterKey(day, EMERGENCY_WALLET_ASK_KEY)}`,
      },
    ],
    learnMore: null,
  };
}
