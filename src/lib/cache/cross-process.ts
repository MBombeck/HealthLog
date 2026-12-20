/**
 * Cache invalidation across processes.
 *
 * The server cache is process-local. In a split deployment
 * (`HEALTHLOG_PROCESS_TYPE=web` beside a worker, or several web containers)
 * a write deletes the cells of the process that made it, and every other
 * process would keep serving the cell from before the write until its
 * ceiling (`ttl-ceiling.ts`) runs out. A nightly cloud sync, an import and a
 * restore all write in the worker, which serves nothing.
 *
 * So in a split deployment every invalidation is also sent as a Postgres
 * NOTIFY on one channel, and every process LISTENs on it with one dedicated
 * session and applies what the others sent. Where no notice arrives (a
 * connection budget too small to spare the session, PgBouncer in
 * transaction mode) the ceiling stays the bound. After a dropped session the
 * process empties its caches once: it cannot know what it missed.
 *
 * A single process (`all`, the default compose file) sends and hears
 * nothing; its own deletes already reach every reader.
 */
import { randomUUID } from "node:crypto";

import { isSplitDeployment } from "@/lib/cache/split-deployment";
import { trackBackgroundTask } from "@/lib/logging/background-tasks";
import { runDetached } from "@/lib/logging/detached";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

export const CACHE_INVALIDATION_CHANNEL = "healthlog_cache";

/** This process, so it can ignore its own notices. */
const ORIGIN = randomUUID();

/** One invalidation as it travels: plain data, applied by `invalidate.ts`. */
export interface InvalidationNotice {
  op: string;
  userId: string | null;
  touchedFrom?: number;
  types?: string[];
}

type Apply = (notice: InvalidationNotice) => void;

/** Send a notice to the other processes. Best effort, never awaited. */
export function broadcastInvalidation(notice: InvalidationNotice): void {
  if (!isSplitDeployment()) return;
  const payload = JSON.stringify({ origin: ORIGIN, ...notice });
  trackBackgroundTask(
    runDetached(() =>
      import("@/lib/db").then(
        ({ prisma }) =>
          prisma.$executeRaw`SELECT pg_notify(${CACHE_INVALIDATION_CHANNEL}, ${payload})`,
      ),
    ).catch((error: unknown) => {
      console.warn(
        "cache.cross_process.notify_failed",
        error instanceof Error ? error.message : String(error),
      );
    }),
  );
}

/**
 * Read one NOTIFY payload. Returns the notice to apply, or null for this
 * process's own notice or anything that is not one.
 */
export function readNotice(
  payload: string | undefined,
): InvalidationNotice | null {
  if (!payload) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const raw = parsed as Record<string, unknown>;
  if (raw.origin === ORIGIN || typeof raw.op !== "string") return null;
  const userId = typeof raw.userId === "string" ? raw.userId : null;
  const notice: InvalidationNotice = { op: raw.op, userId };
  if (typeof raw.touchedFrom === "number") notice.touchedFrom = raw.touchedFrom;
  if (
    Array.isArray(raw.types) &&
    raw.types.every((type) => typeof type === "string")
  ) {
    notice.types = raw.types as string[];
  }
  return notice;
}

const RECONNECT_MS = 5_000;

interface Listener {
  client: import("pg").Client | null;
  stopped: boolean;
}
const LISTENER_KEY = Symbol.for("healthlog.cacheInvalidationListener");

/**
 * Listen for the other processes' notices for as long as the process runs.
 * `apply` deletes locally; `clearAll` empties every cache after a dropped
 * session. Started once per process from the boot.
 */
export async function startCacheInvalidationListener(
  connectionString: string | undefined,
  apply: Apply,
  clearAll: () => void,
): Promise<boolean> {
  if (!isSplitDeployment() || !connectionString) return false;
  const { getCacheListenConnections } = await import("@/lib/db");
  if (getCacheListenConnections() === 0) {
    console.warn(
      "cache.cross_process.listen_off: the connection budget has no session to spare; cached cells live up to the 15-minute ceiling after another process's write",
    );
    return false;
  }
  const slot = globalThis as Record<symbol, Listener | undefined>;
  if (slot[LISTENER_KEY]) return true;
  const listener: Listener = { client: null, stopped: false };
  slot[LISTENER_KEY] = listener;

  const [{ Client }, { timeZoneSessionOptions }] = await Promise.all([
    import("pg"),
    import("@/lib/db-session"),
  ]);
  // Every session but the first one this process opened missed notices.
  let first = true;
  const connect = async (): Promise<void> => {
    const client = new Client({
      connectionString,
      options: timeZoneSessionOptions(),
      // A black-holed route to the database must not hold the boot; the
      // retry below takes over and the ceiling bounds what is served.
      connectionTimeoutMillis: 5_000,
    });
    listener.client = client;
    let retried = false;
    const retry = () => {
      if (retried || listener.stopped) return;
      retried = true;
      void client.end().catch(() => undefined);
      setTimeout(
        () =>
          fireAndForget(connect, { action: "cache.cross_process.reconnect" }),
        RECONNECT_MS,
      ).unref();
    };
    client.on("error", retry);
    client.on("end", retry);
    client.on("notification", (message) => {
      if (message.channel !== CACHE_INVALIDATION_CHANNEL) return;
      const notice = readNotice(message.payload);
      if (notice) apply(notice);
    });
    try {
      await client.connect();
      await client.query(`LISTEN ${CACHE_INVALIDATION_CHANNEL}`);
      // Notices sent while the session was down are gone.
      if (!first) clearAll();
      first = false;
    } catch (error) {
      console.warn(
        "cache.cross_process.listen_failed",
        error instanceof Error ? error.message : String(error),
      );
      first = false;
      retry();
    }
  };
  await connect();
  return true;
}

/** Close the listening session. Tests only: a process listens until it ends. */
export async function __stopCacheInvalidationListenerForTests(): Promise<void> {
  const slot = globalThis as Record<symbol, Listener | undefined>;
  const listener = slot[LISTENER_KEY];
  if (!listener) return;
  listener.stopped = true;
  delete slot[LISTENER_KEY];
  await listener.client?.end().catch(() => undefined);
}
