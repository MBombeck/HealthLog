/**
 * Why a window holds intake but no balance, read from the days the server
 * sent. The card names the input that is actually missing; it never guesses.
 *
 *   - `today`: every day with an intake is today. Today is still running and
 *     stays out of the balance, so nothing is missing yet; the first balance
 *     comes once that day is over.
 *   - `profile`: finished days hold an intake but neither a resting reading
 *     nor the profile for the estimate.
 *   - `active`: finished days hold an intake but no active energy.
 *
 * Kept apart from `energy-balance.ts`, which reads the database, so the
 * client card can import it.
 */
import type { EnergyBalance } from "./energy-balance";

export type EnergyBalanceGap = "today" | "profile" | "active";

export function energyBalanceGap(
  balance: Pick<EnergyBalance, "days" | "estimateGaps">,
): EnergyBalanceGap {
  const eaten = balance.days.filter((d) => !d.partial && d.intakeKcal !== null);
  if (eaten.length === 0) return "today";
  if (
    balance.estimateGaps.length > 0 &&
    eaten.every((d) => d.restingKcal === null)
  ) {
    return "profile";
  }
  return "active";
}
