"use client";

import { useEffect, useState, type ComponentType } from "react";

/**
 * v1.4.28 — client-side mount that pipes Web Vitals measurements
 * to `/api/internal/web-vitals`.
 *
 * Next 16 ships `useReportWebVitals` as the supported hook for
 * capturing CLS / FCP / FID / LCP / TTFB / INP from the live
 * navigation. The hook fires once per metric per page load, so a
 * heavy navigation can produce up to six beacons per route change.
 *
 * v1.4.33 — the reporter previously posted EVERY measurement on
 * EVERY page-load. In production the runtime audit captured
 * `POST /api/internal/web-vitals 429` for almost every metric after
 * the first navigation: six beacons × N navigations burned through
 * the per-IP 60/min route-side rate-limit in seconds, so most samples
 * were dropped before they reached the wide-event sink. Telemetry
 * was self-throttled.
 *
 * Switch to client-side sampling at SAMPLE_RATE: each page-load
 * decides ONCE whether to report and either
 * sends every metric for that load or sends none. Per-load all-or-
 * none keeps a sampled session's vitals coherent (the LCP from one
 * page must be comparable to the CLS from the same page) while
 * cutting traffic by an order of magnitude. The route-side rate-limit
 * stays in place as a backstop against runaway sampling.
 *
 * Delivery transport: `navigator.sendBeacon` when available (queues
 * the POST without blocking the page lifecycle, survives the
 * `pagehide` event) with a `fetch({ keepalive: true })` fallback.
 * The route accepts the payload best-effort and returns 204 even on
 * malformed bodies — beacons must never delay or fail the navigation.
 */
const SAMPLE_RATE = 0.1;

export function WebVitalsReporter() {
  const [Beacon, setBeacon] = useState<ComponentType | null>(null);
  // Drawn after hydration: `Math.random()` is impure. The library is about
  // 3 KB gz that nine page loads in ten have no use for. Not `next/dynamic`:
  // this sits in the root layout, where a file that does not arrive would
  // replace the whole app with the error screen. A lost sample is no loss.
  useEffect(() => {
    if (Math.random() >= SAMPLE_RATE) return;
    let live = true;
    import("./web-vitals-beacon").then(
      (m) => {
        if (live) setBeacon(() => m.WebVitalsBeacon);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return Beacon ? <Beacon /> : null;
}
