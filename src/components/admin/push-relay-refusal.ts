/**
 * Registration refusals the admin can act on, by the `reason` the server
 * reports. Any other reason stays with the state badge.
 */
const REASON_LABEL = new Map<
  string,
  | "admin.pushRelay.reason.inviteRequired"
  | "admin.pushRelay.reason.inviteRejected"
  | "admin.pushRelay.reason.registrationPaused"
>([
  ["invite_required", "admin.pushRelay.reason.inviteRequired"],
  ["invite_rejected", "admin.pushRelay.reason.inviteRejected"],
  ["registration_paused", "admin.pushRelay.reason.registrationPaused"],
]);

/** The reasons an invite code moves on. */
export const INVITE_REASONS = new Set(["invite_required", "invite_rejected"]);

/** The relay's one-time invite code: 24 base64url characters. */
export const INVITE_PATTERN = /^[A-Za-z0-9_-]{24}$/;

/**
 * The refusal of a registration the switch left unfinished, when the admin
 * can act on it; undefined otherwise.
 */
export function relayRefusalLabel(status: {
  offered: boolean;
  instanceId: string | null;
  reason: string | null;
}) {
  return status.offered && !status.instanceId && status.reason
    ? REASON_LABEL.get(status.reason)
    : undefined;
}
