/**
 * Upload routes that do NOT pass through `src/proxy.ts`, and the edge duties
 * `apiHandler` takes over for them.
 *
 * WHY. Next clones the body of every non-GET request the proxy matcher covers
 * so both the proxy and the route can read it, and it reads that clone off the
 * socket into memory up to `experimental.proxyClientMaxBodySize` before the
 * route — and therefore authentication — runs at all. The ceiling was 512 MB
 * so the Apple Health importer could receive whole archives, which meant any
 * anonymous POST to any API path could make the server hold half a gigabyte
 * (twice, one copy per branch of the clone). The ceiling is now 1 MB, and the
 * routes whose legitimate bodies are larger are taken out of the matcher: they
 * stream or bound their own body after authenticating, so nothing reads their
 * body before the caller is known.
 *
 * WHAT THE PROXY DID FOR THEM, AND WHO DOES IT NOW. For an `/api/*` route the
 * proxy refuses traffic in a worker-only container, refuses every mutation on
 * a demo instance (none of these routes is on the demo allowlist), sets the
 * transport security headers and a CSP, and echoes `x-request-id`. `apiHandler`
 * does all of that for the routes listed here (`bypassRouteRefusal`,
 * `applyBypassRouteHeaders`); it already echoes `x-request-id` for every route.
 * The legacy redirects, the retired-route 410s and the page session gate never
 * applied to these paths.
 *
 * ONE LIST, TWO READERS. The matcher in `src/proxy.ts` must be a literal Next
 * can analyse at build time, so it cannot import this list; a test compiles the
 * matcher exactly as Next does and checks it excludes every path here and
 * nothing else under `/api`.
 */
import { shouldRunWeb } from "@/lib/process-type";
import { DEMO_REFUSAL_BODY } from "@/lib/demo-refusal";
import { isDemoMode } from "@/lib/demo-mode";

export const PROXY_BYPASS_ROUTES: readonly string[] = [
  // Streamed archive uploads, up to 1.5 GB.
  "/api/import/apple-health-export",
  "/api/import/health-connect-export",
  "/api/admin/import-apple-health-export",
  // One activity file (.fit, .fit.gz or a one-member ZIP), 10 MB.
  "/api/import/fit",
  // A Gadgetbridge database (512 MB) or a FHIR R4 Bundle (32 MB).
  "/api/import/gadgetbridge",
  "/api/import/fhir-bundle",
  // Backup file upload, up to 512 MB raw.
  "/api/admin/backups/upload",
  // Document vault upload, admin-tunable per-file cap.
  "/api/documents/inbound",
  // Bulk JSON / CSV imports, 16 MB.
  "/api/import",
  "/api/import/csv",
  // Lab and medication CSV imports (v1.44), streamed, 16 MB.
  "/api/import/labs-csv",
  "/api/import/medications-csv",
  // Daylio CSV export (v1.51), streamed, 16 MB.
  "/api/import/daylio-csv",
  // openScale CSV export (v1.51), streamed, 16 MB.
  "/api/import/openscale-csv",
  "/api/medications/intake/dose-history-import",
  // Lab scan upload, 12 MB.
  "/api/labs/ocr/extract",
  // Supplement label photo, 10 MB (v1.43). The one entry with a dynamic
  // segment: `[id]` stands for any one path segment.
  "/api/medications/[id]/ingredients/extract",
  // Avatar image, 2 MB.
  "/api/user/avatar",
  // Native-client batches: measurements 4 MB, workouts 5 MB, the rest 2 MB.
  "/api/measurements/batch",
  "/api/workouts/batch",
  "/api/insights/ecg",
  "/api/mood-entries/bulk",
  "/api/medications/intake/bulk",
  "/api/cycle/day-logs/bulk",
  // The Android Health Connect sync's batch, 4 MB.
  "/api/health-connect/batch",
  // openScale-sync's webhook, 16 MB: a first sync posts the whole history.
  "/api/ingest/openscale",
];

/** An entry with a `[segment]` matches any one path segment there. */
const DYNAMIC_BYPASS_PATTERNS: readonly RegExp[] = PROXY_BYPASS_ROUTES.filter(
  (route) => route.includes("["),
).map(
  (route) =>
    new RegExp(
      `^${route
        .split("/")
        .map((part) => (/^\[[^\]/]+\]$/.test(part) ? "[^/]+" : part))
        .join("/")}$`,
    ),
);

export function isProxyBypassRoute(pathname: string): boolean {
  const normalised =
    pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return (
    PROXY_BYPASS_ROUTES.includes(normalised) ||
    DYNAMIC_BYPASS_PATTERNS.some((pattern) => pattern.test(normalised))
  );
}

/**
 * The transport security headers the proxy puts on every response. Shared so
 * the proxy and the bypass routes cannot drift apart.
 */
export function setBaselineSecurityHeaders(headers: Headers): void {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  // COOP isolates this BrowsingContextGroup from cross-origin popups (a stray
  // `window.opener` is a Spectre-class side channel).
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  // The same pair the proxy sets on every page and API response. The bypass
  // routes (uploads, imports, native batches) answered without them, so a
  // cross-origin page could embed one of their JSON answers as a no-cors
  // subresource where every other route refuses it.
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  // COEP `credentialless` completes the cross-origin-isolation triad without
  // the operational hazard of `require-corp`: cross-origin no-CORS
  // subresources load with credentials stripped instead of being blocked. No
  // shipped surface loads any (the CSP pins `img-src` to `'self' data:`), so
  // it is defence in depth.
  headers.set("Cross-Origin-Embedder-Policy", "credentialless");
  // Shuts the Flash/PDF crossdomain.xml channel some scanners still flag.
  headers.set("X-Permitted-Cross-Domain-Policies", "none");
  // No `preload`: entering a domain on the browsers' list is its owner's
  // decision, and hard to take back.
  if (process.env.NODE_ENV !== "development") {
    headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }
}

/**
 * The CSP for a bypass route's response. These answer JSON, never a page, so
 * the response may load nothing and be framed by nobody.
 */
export const BYPASS_ROUTE_CSP =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export function applyBypassRouteHeaders(headers: Headers): void {
  setBaselineSecurityHeaders(headers);
  headers.set("Content-Security-Policy", BYPASS_ROUTE_CSP);
}

/**
 * The refusals the proxy would have answered with, in the same shape.
 * Returns null when the request may proceed.
 */
export function bypassRouteRefusal(method: string): Response | null {
  if (!shouldRunWeb()) {
    return Response.json(
      {
        data: null,
        error:
          "This container runs the worker only — point HTTP at the web service.",
      },
      { status: 503, headers: { "X-HealthLog-Process-Type": "worker" } },
    );
  }
  const m = method.toUpperCase();
  const isMutation = m !== "GET" && m !== "HEAD" && m !== "OPTIONS";
  if (isDemoMode() && isMutation) {
    return Response.json(DEMO_REFUSAL_BODY, { status: 403 });
  }
  return null;
}
