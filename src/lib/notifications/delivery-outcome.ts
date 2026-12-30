/**
 * Whether a notification somebody wanted failed to go out.
 *
 * True when a channel tried and failed, and when one was not tried because it
 * rests after a failure: both are a delivery still owed, so a producer that
 * claimed a one-time anchor gives it back. False when it was delivered, and
 * when no channel of the account wants the event at all, which settles it.
 */
import type { DispatchOutcome } from "@/lib/notifications/dispatcher";

export function wentUndelivered(outcome: DispatchOutcome): boolean {
  return (
    !outcome.dispatched &&
    outcome.channelsAttempted + (outcome.channelsResting ?? 0) > 0
  );
}
