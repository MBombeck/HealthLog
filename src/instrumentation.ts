import type { Instrumentation } from "next";
import { describeError } from "@/lib/logging/describe-error";

/**
 * The admin notice for a host whose login-IP lookups leave it. The geo
 * resolver evaluates it on its first public-IP lookup; it holds a slot
 * rather than importing the notification layer (see the notice module).
 */
async function registerOfflineGeoNoticeAtBoot(): Promise<void> {
  // Guarded here as well as at the call site: the Edge pass over this file
  // keeps every import a guard does not enclose, and this one reaches the
  // whole notification layer (`edge-graph-node-free-guard.test.ts`).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const { registerOfflineGeoNotice } =
        await import("@/lib/notifications/offline-geo-notice");
      registerOfflineGeoNotice();
    } catch {
      // Without it the lookups still resolve; only the notice is missing.
    }
  }
}

/**
 * Which connections may report a client address (TRUSTED_PROXY_CIDRS,
 * TRUST_PROXY_HOPS), said once, with a bad value named.
 */
async function logProxyTrustAtBootSafely(): Promise<void> {
  // Node-only, guarded like the helper above.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      (await import("@/lib/http/proxy-trust")).logProxyTrustAtBoot();
    } catch {
      // A log line must never break boot.
    }
  }
}

/**
 * `<NAME>_FILE` into `<NAME>`, before anything reads a secret. In the
 * container the entrypoint has done it and this finds nothing; a start without
 * the entrypoint (`node server.js`) is resolved here. An unusable file refuses
 * the start with the variable named, never the value.
 */
async function applySecretFilesAtBoot(): Promise<void> {
  // Guarded here too: the module reads files with `node:fs`.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    (await import("@/lib/boot/secret-files.mjs")).applySecretFiles();
  }
}

/** A fresh instance prints the token that claims its first account. */
async function logSetupTokenAtBootSafely(): Promise<void> {
  // Node-only, guarded like the helpers above (a block, never an early return).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const [{ beginBootStep }, { logSetupTokenAtBoot }, { prisma }] =
        await Promise.all([
          import("@/lib/boot/boot-steps"),
          import("@/lib/auth/setup-token"),
          import("@/lib/db"),
        ]);
      beginBootStep("setup_token");
      await logSetupTokenAtBoot(prisma);
    } catch {
      // A notice must never break boot.
    }
  }
}

/** In a split deployment, hear the other processes' cache invalidations. */
async function startCacheListenAtBoot(): Promise<void> {
  // Guarded like the notice above: the Edge pass keeps unguarded imports.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { beginBootStep } = await import("@/lib/boot/boot-steps");
    beginBootStep("cache_listen");
    try {
      const [{ startCacheInvalidationListener }, invalidate] =
        await Promise.all([
          import("@/lib/cache/cross-process"),
          import("@/lib/cache/invalidate"),
        ]);
      await startCacheInvalidationListener(
        process.env.DATABASE_URL,
        invalidate.applyInvalidationNotice,
        () => invalidate.applyInvalidationNotice({ op: "all", userId: null }),
      );
    } catch {
      // Without the listener the 15-minute ceiling bounds what is served.
    }
  }
}

export async function register() {
  // Only start the worker on the Node.js server runtime (not Edge, not build)
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await applySecretFilesAtBoot();
    // First: every request then carries its socket's address (peer-address).
    (await import("@/lib/http/peer-address")).installPeerAddressStamp();

    // The event-loop monitor comes first, so the loading of the database
    // client and of the worker graph is inside its view, and every stall it
    // reports names the boot step that was running (`boot-steps.ts`).
    const { startEventLoopLagMonitor } =
      await import("@/lib/observability/event-loop-lag");
    const { beginBootStep } = await import("@/lib/boot/boot-steps");
    startEventLoopLagMonitor();

    // Every locale falls back to the English message catalog: a process
    // without a readable `messages/en.json` refuses to start, the file named.
    const { assertDefaultCatalogReadable } =
      await import("@/lib/i18n/server-catalogs");
    assertDefaultCatalogReadable();

    beginBootStep("readiness_summary");

    // First-boot readiness summary: a human-readable block on the core secrets
    // (with the exact fix on a bad one) before any fail-closed loader throws,
    // plus a one-glance status of the optional channels. Runs for every process
    // type (web + worker). Never throws — the real gate stays the loaders.
    try {
      const { logReadinessSummary } =
        await import("@/lib/boot/readiness-summary");
      logReadinessSummary();
    } catch {
      // A readiness summary must never break boot.
    }

    await registerOfflineGeoNoticeAtBoot();
    await logProxyTrustAtBootSafely();

    // Does the configured encryption key open this database? A process whose
    // key does not refuses every API request with one clear 503 and starts
    // neither the producer nor the worker (a wrong key must never write).
    beginBootStep("key_check");
    try {
      const [{ runBootKeyCheck }, { prisma }] = await Promise.all([
        import("@/lib/boot/key-check"),
        import("@/lib/db"),
      ]);
      if (await runBootKeyCheck(prisma)) return;
    } catch (err) {
      console.error(
        "[instrumentation] Encryption key check crashed:",
        describeError(err),
      );
    }

    // Every connection is pinned to UTC; say clearly if one is not.
    beginBootStep("time_zone_check");
    try {
      const [{ runBootTimeZoneCheck }, { prisma }] = await Promise.all([
        import("@/lib/boot/time-zone-check"),
        import("@/lib/db"),
      ]);
      await runBootTimeZoneCheck(prisma);
    } catch {
      // A diagnostic must never break boot.
    }

    await logSetupTokenAtBootSafely();
    // Pulse readers follow the operator's day-mean method, mirrored here.
    beginBootStep("pulse_method_sync");
    try {
      const { startPulseDayMeanMethodSync } =
        await import("@/lib/measurements/pulse-day-mean-method");
      await startPulseDayMeanMethodSync();
    } catch {
      // Without the mirror the process keeps the default method.
    }
    await startCacheListenAtBoot();

    // Every Node process watches its heap as it watches its event loop: a
    // trend line, and one report naming the work in flight before the heap
    // runs out (a heap-limit crash logs nothing else).
    beginBootStep("monitors");
    try {
      const [{ startHttpInFlightTracking }, { startHeapMonitor }] =
        await Promise.all([
          import("@/lib/observability/in-flight"),
          import("@/lib/observability/heap-monitor"),
        ]);
      startHttpInFlightTracking();
      startHeapMonitor();
    } catch {
      // A diagnostic must never break boot.
    }

    // One line when the container's memory limit is below the supported
    // floor. The app keeps running.
    try {
      const { logMemoryFloorAtBoot } = await import("@/lib/support/heap-limit");
      logMemoryFloorAtBoot();
    } catch {
      // A diagnostic must never break boot.
    }

    // The background role starts after the server is up. Awaiting it here
    // held every request, `/api/health` included, for the seconds pg-boss
    // needs to start, provision its queues and run the boot discovery; the
    // probe now answers `starting` meanwhile. A request that enqueues while
    // the boss is not bound yet takes the same path as during a producer
    // reconnect: the enqueue waits for the boss in the background
    // (`enqueueWhenBossReady`, bounded and logged when it gives up), and a
    // route that needs the worker answers 503 until it is up.
    const [
      { shouldRunWorker },
      { markStartup, startupPhase, startupElapsedMs, STARTING_MAX_MS },
    ] = await Promise.all([
      import("@/lib/process-type"),
      import("@/lib/boot/startup-state"),
    ]);
    markStartup("starting");
    // One line when the start takes longer than any real boot; from then on
    // the probe reports plain `degraded` instead of `starting`.
    setTimeout(() => {
      if (startupPhase() === "stalled") {
        console.warn(
          `[boot] The background role is still not up after ${Math.round(STARTING_MAX_MS / 1000)} s; /api/health now reports degraded without "starting".`,
        );
      }
    }, STARTING_MAX_MS + 1_000).unref();
    const ready = (up: boolean) => {
      const elapsed = startupElapsedMs();
      markStartup(up ? "ready" : "failed");
      process.stdout.write(
        `[boot] background role ${up ? "ready" : "failed"} after ${elapsed ?? 0} ms\n`,
      );
    };
    if (!shouldRunWorker()) {
      // Split deployment: web requests still produce queue jobs, but this
      // process owns no schedules, supervision, or consumers.
      void (async () => {
        try {
          beginBootStep("producer_start");
          const { startGlobalBossProducer } =
            await import("@/lib/jobs/boss-instance");
          const boss = await startGlobalBossProducer(process.env.DATABASE_URL);
          if (boss) {
            const { registerShutdownHandlers } =
              await import("@/lib/jobs/reminder/worker-lifecycle");
            registerShutdownHandlers(boss);
          }
          ready(boss !== null);
          const { reportBootSteps } = await import("@/lib/boot/boot-steps");
          await reportBootSteps();
        } catch (err) {
          ready(false);
          // Queue-backed garnishes degrade independently; never make the web
          // server unavailable because its producer connection failed.
          console.error(
            "[instrumentation] Failed to start pg-boss producer:",
            describeError(err),
          );
        }
      })();
      return;
    }

    void (async () => {
      const { WideEventBuilder } = await import("@/lib/logging/event-builder");
      const { emitIfSampled } = await import("@/lib/logging/transports");

      // Emit startup event
      const startupEvt = new WideEventBuilder("background");
      startupEvt.setBackground({ task_name: "startup" });

      try {
        beginBootStep("worker_import");
        const { startReminderWorker } =
          await import("@/lib/jobs/reminder-worker");
        await startReminderWorker();
        ready(true);

        startupEvt.addMeta("reminder_worker", "started");
        startupEvt.finish();
        emitIfSampled(startupEvt.toJSON());
      } catch (err) {
        ready(false);
        startupEvt.setError(err);
        startupEvt.addMeta("reminder_worker", "failed");
        startupEvt.finish();
        emitIfSampled(startupEvt.toJSON());

        // Still log to stderr for container health checks
        console.error(
          "[instrumentation] CRITICAL: Failed to start reminder worker:",
          describeError(err),
        );
      }
    })();
  }
}

export const onRequestError: Instrumentation.onRequestError = async (
  error,
  request,
  context,
) => {
  // Prisma-based settings lookup is not available in edge instrumentation. A
  // block, not an early return: `next dev --webpack` keeps the imports after a
  // `return` in the Edge pass and then fails on `pg`.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const [
        { getGlitchtipSettings },
        { sendGlitchtipEvent },
        { telemetryUrl },
      ] = await Promise.all([
        import("@/lib/monitoring-settings"),
        import("@/lib/monitoring/glitchtip"),
        import("@/lib/monitoring/telemetry-url"),
      ]);

      const settings = await getGlitchtipSettings();
      if (!settings.glitchtipEnabled || !settings.glitchtipDsn) return;

      const err =
        error instanceof Error
          ? error
          : new Error(
              typeof error === "string" ? error : "Unhandled request error",
            );

      // Skip expected errors from bot scanners (malformed JSON bodies)
      if (err instanceof SyntaxError) return;

      const userAgentHeader = request.headers["user-agent"];
      const userAgent = Array.isArray(userAgentHeader)
        ? userAgentHeader[0]
        : userAgentHeader;

      const details = [
        `Route: ${context.routePath}`,
        `Type: ${context.routeType}`,
        `Router: ${context.routerKind}`,
        `Method: ${request.method}`,
        `Path: ${telemetryUrl(request.path)}`,
        context.renderSource ? `Render: ${context.renderSource}` : null,
        context.revalidateReason
          ? `Revalidate: ${context.revalidateReason}`
          : null,
      ]
        .filter(Boolean)
        .join(" | ");

      const message = `${err.message} [${details}]`.slice(0, 1900);

      // Try to get request_id from Wide Event context
      let requestId: string | undefined;
      try {
        const { getEvent } = await import("@/lib/logging/context");
        requestId = getEvent()?.getRequestId();
      } catch {
        // Logging not available in this context
      }

      const delivery = await sendGlitchtipEvent({
        dsn: settings.glitchtipDsn,
        input: {
          environment: settings.glitchtipEnvironment || "production",
          message,
          stack: err.stack,
          level: "error",
          type: err.name || "RequestError",
          url: request.path,
          userAgent,
          sourceTag: "healthlog-server",
          requestId,
        },
      });

      if (!delivery.ok) {
        console.error(
          "Global Glitchtip request error reporting failed:",
          delivery.status,
          delivery.details,
        );
      }
    } catch (reportError) {
      console.error(
        "Global Glitchtip request error reporting crashed:",
        describeError(reportError),
      );
    }
  }
};
