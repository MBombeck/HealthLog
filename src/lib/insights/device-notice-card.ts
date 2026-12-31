/**
 * Which of a record's device notices the notice card shows, decided once on
 * the server so the web and the phone apps agree.
 *
 * Two rules. A notice counts as new for thirty days after it happened (the
 * same span the iPhone app uses on Today). And the card can be put away: that
 * covers the notices it held at that moment and nothing else, so a notice
 * nobody has put away stays in sight for its thirty days.
 *
 * "Held at that moment" is read from when a notice reached this server, not
 * from when it happened: a watch that syncs late can deliver an irregular
 * rhythm from last week after the card was closed, and that one has not been
 * seen by anybody.
 *
 * The put-away mark is a dismissed hint of the person looking
 * (`src/lib/hints/dismissible-hints.ts`), `rhythm-events.<record>:<arrival>`.
 * The record is part of it because a guardian's list covers several records.
 * No notice is deleted; the full history stays in the measurement list.
 */
import { hintId } from "@/lib/hints/dismissible-hints";

/** How many days a notice counts as new. */
export const DEVICE_NOTICE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface DeviceNoticeCard {
  days: number;
  /** The notices to show, in the order given; empty means no card. */
  eventIds: string[];
  /** The hint id that puts exactly these away; null without a card. */
  putAwayId: string | null;
}

export function deviceNoticeCard(input: {
  recordId: string;
  notices: readonly { id: string; measuredAt: Date; createdAt: Date }[];
  /** The dismissed hints of the account that is looking. */
  dismissedHints: readonly string[];
  now: Date;
}): DeviceNoticeCard {
  const prefix = hintId("rhythm-events", `${input.recordId}:`);
  const putAwayUpTo = input.dismissedHints
    .filter((id) => id.startsWith(prefix))
    .map((id) => Number(id.slice(prefix.length)))
    .filter(Number.isFinite)
    .reduce((max, ms) => Math.max(max, ms), 0);
  const since = input.now.getTime() - DEVICE_NOTICE_DAYS * DAY_MS;

  const shown = input.notices.filter(
    (n) =>
      n.measuredAt.getTime() >= since && n.createdAt.getTime() > putAwayUpTo,
  );
  return {
    days: DEVICE_NOTICE_DAYS,
    eventIds: shown.map((n) => n.id),
    putAwayId:
      shown.length > 0
        ? `${prefix}${Math.max(...shown.map((n) => n.createdAt.getTime()))}`
        : null,
  };
}
