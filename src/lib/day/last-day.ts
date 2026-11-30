/**
 * The last day the layer showed, per browser, so the docked day can be shut
 * to a narrow edge and brought back on another page (v1.42).
 *
 * A convenience, not a record: it lives in `localStorage`, every read and
 * write is wrapped because storage can throw (private windows, blocked site
 * data), and an unreadable store means "nothing remembered". The value is
 * bound to the account and the record it was read in (`owner`), so another
 * account on the same browser, or the same person reading a shared record,
 * never gets it back; a session end removes it outright
 * (`clearCachesForSessionEnd`).
 *
 * Beside the day it keeps whether the day was left open (`open`): a page
 * change drops `?day=` from the URL, and the docked column would fold to its
 * edge on every navigation. Open stays open until the person folds or closes
 * it; the layer reopens the remembered day on the next page that docks it.
 *
 * Both hold for the calendar day they were written on (`on`) and no longer.
 * The edge names the remembered day even while it is shut, so a day looked
 * at weeks ago kept labelling the edge as if it were the one in view; from
 * the next day on the edge names today again, and nothing reopens on its own.
 * A value without `on` (an older build wrote it) counts as stale.
 *
 * Client-only and free of Zod and server imports, like `contract.ts`.
 */
import type { DateKey } from "@/lib/day/contract";

export const LAST_DAY_STORAGE_KEY = "healthlog.day.last";

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Same-tab change signal; the `storage` event only fires in other tabs. */
export const LAST_DAY_CHANGE_EVENT = "healthlog:day-last";

interface Stored {
  owner: string;
  day: DateKey;
  /** Left open by the person; absent in a value an older build wrote. */
  open?: boolean;
  /** The calendar day it was written on; absent in an older value. */
  on?: DateKey;
}

function safeLocalStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readStored(
  owner: string | null,
  storage: Pick<Storage, "getItem"> | null,
): Stored | null {
  if (owner === null || !storage) return null;
  try {
    const raw = storage.getItem(LAST_DAY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Stored> | null;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      parsed.owner !== owner ||
      typeof parsed.day !== "string" ||
      !DATE_KEY.test(parsed.day)
    ) {
      return null;
    }
    return {
      owner,
      day: parsed.day,
      open: parsed.open === true,
      on:
        typeof parsed.on === "string" && DATE_KEY.test(parsed.on)
          ? parsed.on
          : undefined,
    };
  } catch {
    return null;
  }
}

/** What `owner` stored today, or null (nothing, someone else's, unreadable, stale). */
function readToday(
  owner: string | null,
  today: DateKey,
  storage: Pick<Storage, "getItem"> | null,
): Stored | null {
  const held = readStored(owner, storage);
  return held?.on === today ? held : null;
}

/**
 * The day `owner` remembered today, or null (nothing, someone else's,
 * unreadable, or written on an earlier day).
 */
export function readLastDay(
  owner: string | null,
  today: DateKey,
  storage: Pick<Storage, "getItem"> | null = safeLocalStorage(),
): DateKey | null {
  return readToday(owner, today, storage)?.day ?? null;
}

/** Whether `owner` left the remembered day open today. False when unknown. */
export function readDayOpen(
  owner: string | null,
  today: DateKey,
  storage: Pick<Storage, "getItem"> | null = safeLocalStorage(),
): boolean {
  return readToday(owner, today, storage)?.open === true;
}

function notify() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(LAST_DAY_CHANGE_EVENT));
  }
}

/**
 * Remember `day` as the last one `owner` opened, and as open, for `today`.
 * Best effort.
 */
export function writeLastDay(
  owner: string,
  day: DateKey,
  today: DateKey,
  storage: Pick<Storage, "getItem" | "setItem"> | null = safeLocalStorage(),
): void {
  if (!storage) return;
  try {
    const held = readStored(owner, storage);
    if (held?.day === day && held.open && held.on === today) return;
    storage.setItem(
      LAST_DAY_STORAGE_KEY,
      JSON.stringify({ owner, day, open: true, on: today } satisfies Stored),
    );
  } catch {
    return;
  }
  notify();
}

/**
 * The person folded or closed the day: keep the day for the edge, but do not
 * reopen it on the next page. Best effort.
 */
export function writeDayClosed(
  owner: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null = safeLocalStorage(),
): void {
  if (!storage) return;
  try {
    const held = readStored(owner, storage);
    if (!held || !held.open) return;
    storage.setItem(
      LAST_DAY_STORAGE_KEY,
      JSON.stringify({ ...held, open: false } satisfies Stored),
    );
  } catch {
    return;
  }
  notify();
}

/** Forget the remembered day, whoever it belonged to (a session end). */
export function clearLastDay(
  storage: Pick<Storage, "removeItem"> | null = safeLocalStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(LAST_DAY_STORAGE_KEY);
  } catch {
    return;
  }
  notify();
}

/** For `useSyncExternalStore`: storage changes here and in other tabs. */
export function subscribeLastDay(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === LAST_DAY_STORAGE_KEY) callback();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(LAST_DAY_CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(LAST_DAY_CHANGE_EVENT, callback);
  };
}
