/**
 * Withings webhook subscriptions: the callback URL, the per-category
 * subscription state, and the hourly repair that retries what is due.
 */
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import { getEvent } from "@/lib/logging/context";
import { subscribeWebhook, unsubscribeWebhook } from "./client";
import { classifyError, WithingsApiError } from "./response-classifier";
import { getValidToken, type WithingsValidToken } from "./sync";

/**
 * Build the callback URL handed to Withings at `Notify.subscribe` time.
 *
 * The shared secret is a path segment (`/api/withings/webhook/<secret>`)
 * and not a query parameter, which every reverse-proxy access log
 * captures. Withings has no
 * mechanism for setting custom HTTP headers on outgoing notifications
 * and never signs the body, so the callback URL is the only
 * authenticity surface a subscriber controls — the path-segment form
 * is the largest practical shift away from the loggable query string.
 *
 * When `WITHINGS_WEBHOOK_SECRET` is unset (dev / new install before
 * provisioning) we fall back to the bare legacy URL so subscribe
 * doesn't 500 — the route handler will then reject every inbound
 * delivery with 401 anyway.
 */
export function getWithingsWebhookCallbackUrl(): string {
  const baseUrl = `${process.env.NEXT_PUBLIC_APP_URL}/api/withings/webhook`;
  const secret = process.env.WITHINGS_WEBHOOK_SECRET;
  if (!secret) return baseUrl;
  // Path-segment form. Withings preserves the full callback URL on
  // every notification, so once a subscription is created with this
  // URL every delivery carries the secret in the path rather than the
  // query string. Encode for safety even though we expect a strong
  // random secret.
  return `${baseUrl}/${encodeURIComponent(secret)}`;
}

/**
 * The callback URL subscriptions made before v1.4.25 carry, the secret in
 * the query, spelled exactly as it was then so Withings matches it on
 * revoke. `null` without a secret, when there is no such form.
 */
export function getWithingsLegacyWebhookCallbackUrl(): string | null {
  const secret = process.env.WITHINGS_WEBHOOK_SECRET;
  if (!secret) return null;
  const url = new URL(
    `${process.env.NEXT_PUBLIC_APP_URL}/api/withings/webhook`,
  );
  url.searchParams.set("secret", secret);
  return url.toString();
}

/**
 * Withings notify appli categories HealthLog ingests. Each category requires
 * an independent upstream subscription.
 */
export const WITHINGS_NOTIFY_APPLIS = [1, 2, 4, 16, 44] as const;

export type WithingsNotifyAppli = (typeof WITHINGS_NOTIFY_APPLIS)[number];
export type WithingsNotifyAppliKey = `${WithingsNotifyAppli}`;
/**
 * `legacy`: Withings delivered this category to the query-form URL, so the
 * repair subscribes it on the path form and then revokes the query form.
 */
export type WithingsWebhookSubscriptionStatus =
  | "pending"
  | "success"
  | "transient"
  | "persistent"
  | "reauth_required"
  | "legacy";

/** A category the hourly repair still has to subscribe. */
function isDueStatus(status: WithingsWebhookSubscriptionStatus): boolean {
  return status === "pending" || status === "transient" || status === "legacy";
}

export interface WithingsWebhookSubscriptionOutcome {
  status: WithingsWebhookSubscriptionStatus;
  attemptCount: number;
  lastAttemptAt: string | null;
  nextRetryAt: string | null;
  withingsStatus: number | null;
}

export interface WithingsWebhookSubscriptionStateV1 {
  version: 1;
  outcomes: Record<WithingsNotifyAppliKey, WithingsWebhookSubscriptionOutcome>;
}

export const WITHINGS_SUBSCRIPTION_BASE_RETRY_MS = 5 * 60 * 1000;
export const WITHINGS_SUBSCRIPTION_MAX_RETRY_MS = 24 * 60 * 60 * 1000;

const WITHINGS_SUBSCRIPTION_STATUSES: Record<
  WithingsWebhookSubscriptionStatus,
  true
> = {
  pending: true,
  success: true,
  transient: true,
  persistent: true,
  reauth_required: true,
  legacy: true,
};

function createPendingSubscriptionOutcome(
  now: Date,
): WithingsWebhookSubscriptionOutcome {
  return {
    status: "pending",
    attemptCount: 0,
    lastAttemptAt: null,
    nextRetryAt: now.toISOString(),
    withingsStatus: null,
  };
}

export function createPendingWithingsWebhookSubscriptionState(
  now: Date = new Date(),
): WithingsWebhookSubscriptionStateV1 {
  return {
    version: 1,
    outcomes: Object.fromEntries(
      WITHINGS_NOTIFY_APPLIS.map((appli) => [
        String(appli),
        createPendingSubscriptionOutcome(now),
      ]),
    ) as WithingsWebhookSubscriptionStateV1["outcomes"],
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDateStringOrNull(value: unknown): value is string | null {
  return (
    value === null ||
    (typeof value === "string" && Number.isFinite(Date.parse(value)))
  );
}

function parseSubscriptionOutcome(
  value: unknown,
): WithingsWebhookSubscriptionOutcome | null {
  if (!isObject(value)) return null;
  if (
    typeof value.status !== "string" ||
    !WITHINGS_SUBSCRIPTION_STATUSES[
      value.status as WithingsWebhookSubscriptionStatus
    ] ||
    !Number.isSafeInteger(value.attemptCount) ||
    (value.attemptCount as number) < 0 ||
    !isDateStringOrNull(value.lastAttemptAt) ||
    !isDateStringOrNull(value.nextRetryAt) ||
    !(
      value.withingsStatus === null ||
      (typeof value.withingsStatus === "number" &&
        Number.isSafeInteger(value.withingsStatus))
    )
  ) {
    return null;
  }

  const status = value.status as WithingsWebhookSubscriptionStatus;
  if (isDueStatus(status) !== (value.nextRetryAt !== null)) return null;

  return {
    status,
    attemptCount: value.attemptCount as number,
    lastAttemptAt: value.lastAttemptAt,
    nextRetryAt: value.nextRetryAt,
    withingsStatus: value.withingsStatus as number | null,
  };
}

/**
 * Persisted JSON is an untrusted compatibility boundary. Unknown versions or
 * malformed outcomes reset to a fully pending v1 state rather than silently
 * treating a category as subscribed.
 */
export function parseWithingsWebhookSubscriptionState(
  value: unknown,
  now: Date = new Date(),
): WithingsWebhookSubscriptionStateV1 {
  const pending = createPendingWithingsWebhookSubscriptionState(now);
  if (!isObject(value) || value.version !== 1 || !isObject(value.outcomes)) {
    return pending;
  }

  const outcomes = { ...pending.outcomes };
  for (const appli of WITHINGS_NOTIFY_APPLIS) {
    const key = String(appli) as WithingsNotifyAppliKey;
    const raw = value.outcomes[key];
    if (raw === undefined) continue;
    const parsed = parseSubscriptionOutcome(raw);
    if (!parsed) return pending;
    outcomes[key] = parsed;
  }
  return { version: 1, outcomes };
}

function subscriptionBackoffMs(attemptCount: number): number {
  const exponent = Math.min(Math.max(attemptCount - 1, 0), 30);
  return Math.min(
    WITHINGS_SUBSCRIPTION_BASE_RETRY_MS * 2 ** exponent,
    WITHINGS_SUBSCRIPTION_MAX_RETRY_MS,
  );
}

function earliestSubscriptionRetryAt(
  state: WithingsWebhookSubscriptionStateV1,
): Date | null {
  let earliest: number | null = null;
  for (const outcome of Object.values(state.outcomes)) {
    if (!isDueStatus(outcome.status) || outcome.nextRetryAt === null) {
      continue;
    }
    const timestamp = Date.parse(outcome.nextRetryAt);
    if (earliest === null || timestamp < earliest) earliest = timestamp;
  }
  return earliest === null ? null : new Date(earliest);
}

async function persistWithingsWebhookSubscriptionState(
  connectionId: string,
  state: WithingsWebhookSubscriptionStateV1,
): Promise<void> {
  await prisma.withingsConnection.update({
    where: { id: connectionId },
    data: {
      webhookSubscriptionState: state as unknown as Prisma.InputJsonValue,
      webhookSubscriptionRetryAt: earliestSubscriptionRetryAt(state),
    },
  });
}

function subscriptionFailureOutcome(
  previous: WithingsWebhookSubscriptionOutcome,
  err: unknown,
  now: Date,
): WithingsWebhookSubscriptionOutcome {
  const classified = classifyError(err);
  const classification = classified === "success" ? "transient" : classified;
  const attemptCount = previous.attemptCount + 1;
  const withingsStatus =
    err instanceof WithingsApiError &&
    typeof err.withingsStatus === "number" &&
    Number.isSafeInteger(err.withingsStatus)
      ? err.withingsStatus
      : null;
  return {
    status: classification,
    attemptCount,
    lastAttemptAt: now.toISOString(),
    nextRetryAt:
      classification === "transient"
        ? new Date(
            now.getTime() + subscriptionBackoffMs(attemptCount),
          ).toISOString()
        : null,
    withingsStatus,
  };
}

async function reconcileWithingsWebhookSubscriptions(
  userId: string,
  now: Date,
): Promise<void> {
  const connection = await prisma.withingsConnection.findUnique({
    where: { userId },
    select: {
      id: true,
      webhookSubscriptionState: true,
    },
  });
  if (!connection) return;

  const state = parseWithingsWebhookSubscriptionState(
    connection.webhookSubscriptionState,
    now,
  );
  const dueApplis = WITHINGS_NOTIFY_APPLIS.filter((appli) => {
    const outcome = state.outcomes[String(appli) as WithingsNotifyAppliKey];
    return (
      isDueStatus(outcome.status) &&
      outcome.nextRetryAt !== null &&
      Date.parse(outcome.nextRetryAt) <= now.getTime()
    );
  });
  if (dueApplis.length === 0) return;

  let tokenInfo: WithingsValidToken | null;
  try {
    tokenInfo = await getValidToken(userId, { throwOnRefreshFailure: true });
  } catch (err) {
    for (const appli of dueApplis) {
      const key = String(appli) as WithingsNotifyAppliKey;
      state.outcomes[key] = subscriptionFailureOutcome(
        state.outcomes[key],
        err,
        now,
      );
      await persistWithingsWebhookSubscriptionState(connection.id, state);
    }
    return;
  }

  if (!tokenInfo) {
    for (const appli of dueApplis) {
      const key = String(appli) as WithingsNotifyAppliKey;
      const previous = state.outcomes[key];
      state.outcomes[key] = {
        status: "reauth_required",
        attemptCount: previous.attemptCount + 1,
        lastAttemptAt: now.toISOString(),
        nextRetryAt: null,
        withingsStatus: null,
      };
      await persistWithingsWebhookSubscriptionState(connection.id, state);
    }
    return;
  }

  const callbackUrl = getWithingsWebhookCallbackUrl();
  const legacyUrl = getWithingsLegacyWebhookCallbackUrl();
  for (const appli of dueApplis) {
    const key = String(appli) as WithingsNotifyAppliKey;
    const previous = state.outcomes[key];
    try {
      await subscribeWebhook(tokenInfo.accessToken, callbackUrl, appli);
      // The path form is live first, so no delivery falls between the two.
      // A failed revoke leaves the path form standing; the next delivery on
      // the query form marks the category again, later each time
      // (`legacyMoveDueAt`).
      if (previous.status === "legacy" && legacyUrl) {
        try {
          await unsubscribeWebhook(tokenInfo.accessToken, legacyUrl, appli);
        } catch {
          getEvent()?.addWarning(
            `Webhook legacy revoke failed (appli=${appli})`,
          );
        }
      }
      state.outcomes[key] = {
        status: "success",
        attemptCount: previous.attemptCount + 1,
        lastAttemptAt: now.toISOString(),
        nextRetryAt: null,
        withingsStatus: null,
      };
      getEvent()?.addMeta(`webhook_subscribed_${appli}`, userId);
    } catch (err) {
      state.outcomes[key] = subscriptionFailureOutcome(previous, err, now);
      const outcome = state.outcomes[key];
      getEvent()?.addWarning(
        `Webhook subscription failed (appli=${appli}, classification=${outcome.status}, status=${outcome.withingsStatus ?? "unknown"})`,
      );
    }
    await persistWithingsWebhookSubscriptionState(connection.id, state);
  }
}

/**
 * When a category that still delivers to the query form may be moved again.
 * The first move is due at once; one whose revoke failed waits the
 * subscription backoff from its last attempt, up to a day. Without the wait a
 * revoke that can never succeed (the app's address changed since) would be
 * tried every hour for good.
 */
function legacyMoveDueAt(
  previous: WithingsWebhookSubscriptionOutcome,
  now: Date,
): string {
  const waitedUntil =
    previous.lastAttemptAt === null
      ? 0
      : Date.parse(previous.lastAttemptAt) +
        subscriptionBackoffMs(previous.attemptCount);
  return new Date(Math.max(now.getTime(), waitedUntil)).toISOString();
}

/**
 * A delivery arrived on the query-form URL: queue its category for the
 * repair to move onto the path form. A category already queued keeps its
 * retry time; one that needs a reconnect is left alone.
 */
export async function markWithingsLegacySubscription(
  userId: string,
  appli: number | null,
  now: Date = new Date(),
): Promise<void> {
  if (!WITHINGS_NOTIFY_APPLIS.some((known) => known === appli)) return;
  const key = String(appli) as WithingsNotifyAppliKey;
  const connection = await prisma.withingsConnection.findUnique({
    where: { userId },
    select: { id: true, webhookSubscriptionState: true, updatedAt: true },
  });
  if (!connection) return;
  const state = parseWithingsWebhookSubscriptionState(
    connection.webhookSubscriptionState,
    now,
  );
  const previous = state.outcomes[key];
  const { status } = previous;
  if (status === "legacy" || (status !== "success" && !isDueStatus(status))) {
    return;
  }
  state.outcomes[key] = {
    ...previous,
    status: "legacy",
    nextRetryAt: previous.nextRetryAt ?? legacyMoveDueAt(previous, now),
  };
  // Only onto the row as read: a repair that wrote in between keeps its
  // result, and the next query-form delivery marks the category again.
  await prisma.withingsConnection.updateMany({
    where: { id: connection.id, updatedAt: connection.updatedAt },
    data: {
      webhookSubscriptionState: state as unknown as Prisma.InputJsonValue,
      webhookSubscriptionRetryAt: earliestSubscriptionRetryAt(state),
    },
  });
}

/**
 * Initial setup and reconnect both reconcile the durable state. Successful
 * categories are retained; reconnect resets the JSON before calling this.
 */
export async function setupWebhook(
  userId: string,
  now: Date = new Date(),
): Promise<void> {
  await reconcileWithingsWebhookSubscriptions(userId, now);
}

/**
 * Hourly repair discovers only rows whose indexed retry timestamp is due, then
 * narrows again to due pending/transient categories inside the validated JSON.
 */
export async function retryDueWithingsWebhookSubscriptions(
  now: Date = new Date(),
): Promise<number> {
  const connections = await prisma.withingsConnection.findMany({
    where: { webhookSubscriptionRetryAt: { lte: now } },
    select: { userId: true },
  });
  for (const connection of connections) {
    await reconcileWithingsWebhookSubscriptions(connection.userId, now);
  }
  return connections.length;
}
