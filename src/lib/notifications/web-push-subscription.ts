import { apiFetchRaw, throwApiError } from "@/lib/api/api-fetch";

/**
 * Which account asked for push in this browser. A browser has one
 * subscription and it outlives a session the server ended, so without this
 * the next person to sign in here would be subscribed without asking.
 */
const OWNER_KEY = "healthlog-web-push-account";
/** Set while nobody is signed in here: the next sign-in stores it again. */
const SIGNED_OUT_KEY = "healthlog-web-push-signed-out";
/** The subscription was there at a sign-in and nobody knows whose it is. */
const OWNER_UNKNOWN = "unknown";

/** The account on screen, from the last `/api/auth/me`. */
let currentAccountId: string | null = null;

function readMark(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeMark(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Without storage the subscription is never restored, only never wrongly.
  }
}

/** This browser's push subscription, or null when it has none. */
async function browserSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    return null;
  }
  const registration = await navigator.serviceWorker.getRegistration("/sw.js");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/**
 * Bounded: on a connection that is up but carries nothing, sign-out would
 * otherwise wait out the browser's own timeout before it even starts.
 */
function deleteServerRow(subscription: PushSubscription): Promise<Response> {
  return apiFetchRaw("/api/notifications/web-push", {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
    signal: AbortSignal.timeout(5_000),
  });
}

/**
 * Store this browser's subscription for the signed-in account. Also run for a
 * subscription the browser already holds, so a row the server lost comes
 * back and a channel switched off by failed sends is turned on again.
 */
export async function saveWebPushSubscription(
  subscription: PushSubscription,
): Promise<Response> {
  const accountId = currentAccountId;
  const subJson = subscription.toJSON();
  const res = await apiFetchRaw("/api/notifications/web-push", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint: subJson.endpoint,
      keys: {
        p256dh: subJson.keys?.p256dh ?? "",
        auth: subJson.keys?.auth ?? "",
      },
    }),
  });
  if (res.ok && accountId) writeMark(OWNER_KEY, accountId);
  return res;
}

/**
 * Store this browser's subscription again after the server dropped the
 * account's rows: signing out everywhere and a password change remove them
 * all, because a row names no session. Only for the account that subscribed
 * here. Best effort; opening Browser Push does the same.
 */
export async function restoreWebPush(): Promise<void> {
  try {
    const subscription = await browserSubscription();
    if (
      subscription &&
      currentAccountId !== null &&
      readMark(OWNER_KEY) === currentAccountId
    ) {
      await saveWebPushSubscription(subscription);
    }
  } catch {
    // See above.
  }
}

/** The server said nobody is signed in here (every `/auth/*` page asks). */
export function noteWebPushSignedOut(): void {
  currentAccountId = null;
  writeMark(SIGNED_OUT_KEY, "1");
}

/**
 * The account `/api/auth/me` named. The first one after a sign-in stores the
 * subscription again where that account made it. A subscription from before
 * this was recorded belongs to the account whose session simply goes on.
 */
export async function noteWebPushAccount(accountId: string): Promise<void> {
  currentAccountId = accountId;
  const signedIn = readMark(SIGNED_OUT_KEY) !== null;
  const owner = readMark(OWNER_KEY);
  if (!signedIn && owner !== null) return;
  try {
    const subscription = await browserSubscription();
    if (subscription && owner === null) {
      writeMark(OWNER_KEY, signedIn ? OWNER_UNKNOWN : accountId);
    } else if (subscription && owner === accountId) {
      // Kept for the next load when the server could not answer.
      const res = await saveWebPushSubscription(subscription);
      if (res.status >= 500) return;
    }
    writeMark(SIGNED_OUT_KEY, null);
  } catch {
    // Offline, or the browser refused: the next load tries again.
  }
}

/**
 * "Disable push": remove the server row, then the browser's own
 * subscription. Does nothing when the browser has none.
 */
export async function unsubscribeWebPush(): Promise<void> {
  const subscription = await browserSubscription();
  if (!subscription) return;
  // A row that stays would send on until the push service reports it gone.
  const res = await deleteServerRow(subscription);
  if (!res.ok) await throwApiError(res);
  await subscription.unsubscribe();
}

/**
 * Run a sign-out with this browser's push subscription taken off the account.
 * A subscription left behind keeps showing that account's reminders on this
 * browser, to whoever uses it next.
 *
 * The server row goes first, while the session can still name it; the
 * browser's subscription only once `signOut` resolved. A refused sign-out
 * stores the row again, so the person who is still signed in keeps push.
 * Failures around the subscription never block the sign-out.
 */
export async function signOutWithoutWebPush(
  signOut: () => Promise<unknown>,
): Promise<void> {
  const subscription = await browserSubscription().catch(() => null);
  if (subscription) await deleteServerRow(subscription).catch(() => null);
  try {
    await signOut();
  } catch (failure) {
    if (subscription) {
      await saveWebPushSubscription(subscription).catch(() => null);
    }
    throw failure;
  }
  await subscription?.unsubscribe().catch(() => false);
}
