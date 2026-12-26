"use client";

import { useReportWebVitals } from "next/web-vitals";

import { apiFetchRaw } from "@/lib/api/api-fetch";

/**
 * Sends every Web Vitals measurement of this page load. Mounted by
 * `web-vitals-reporter.tsx` for the sampled loads only; the library reads the
 * browser's buffered entries, so what happened before it loaded is counted.
 */
export function WebVitalsBeacon() {
  useReportWebVitals(report);
  return null;
}

/** Module-level, so a re-render of the shell does not subscribe again. */
function report(
  metric: Parameters<Parameters<typeof useReportWebVitals>[0]>[0],
) {
  const body = JSON.stringify({
    id: metric.id,
    name: metric.name,
    value: metric.value,
    delta: metric.delta,
    rating: metric.rating,
    navigationType: metric.navigationType,
  });
  const url = "/api/internal/web-vitals";

  if (
    typeof navigator !== "undefined" &&
    typeof navigator.sendBeacon === "function"
  ) {
    navigator.sendBeacon(url, new Blob([body], { type: "application/json" }));
    return;
  }

  // Fallback for non-`sendBeacon` browsers — `keepalive` keeps the
  // request alive past navigation. We deliberately ignore the
  // response (it's a beacon, not a transaction).
  void apiFetchRaw(url, {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json" },
    keepalive: true,
  }).catch(() => undefined);
}
