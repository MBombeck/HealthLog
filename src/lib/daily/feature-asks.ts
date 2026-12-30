/**
 * The asks that offer a feature the person has not used yet, worded and in
 * the order they are asked (`FEATURE_ASK_KINDS` in `asks.ts`).
 */
import type { AskLoadInputs, DailyAsk } from "@/lib/daily/asks";
import { buildBpWeekAsk } from "@/lib/daily/bp-week-ask-row";
import { buildEmergencyWalletAsk } from "@/lib/daily/emergency-wallet-ask";

export function featureAsksFor(
  input: Pick<AskLoadInputs, "emergencyWalletAsk" | "bpWeekOffer"> & {
    todayLocalDate: string;
  },
  t: (key: string, params?: Record<string, string | number>) => string,
): DailyAsk[] {
  return [
    ...(input.emergencyWalletAsk
      ? [buildEmergencyWalletAsk(t, input.todayLocalDate)]
      : []),
    ...(input.bpWeekOffer ? [buildBpWeekAsk(t, input.bpWeekOffer)] : []),
  ];
}
