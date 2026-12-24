/**
 * Typed client-side fetch wrapper for same-origin `/api/...` routes.
 *
 * Every API route responds with the `{ data, error, meta? }` envelope
 * (see `src/lib/api-response.ts`). Before this wrapper, ~250 client call
 * sites hand-rolled the same four lines — `fetch`, `.ok` check, `await
 * res.json()`, `.data` unwrap — with subtly divergent error handling.
 * This module is the one client-side entry point; the ESLint rule
 * `healthlog/api-fetch-required` flags raw `fetch("/api/…")` calls in
 * `src/components/` + `src/app/` at authoring time.
 *
 * Contract:
 *   - `apiFetch<T>(path, init?)` resolves with the unwrapped `data`
 *     payload (typed via the generic) on a 2xx response. A 204 / empty
 *     body resolves with `undefined`.
 *   - On a non-OK response it throws `ApiError` — `message` extracted
 *     through `readError` (server envelope `error` string, falling back
 *     to `Request failed (<status>)`), `status` carrying the HTTP code,
 *     `meta` carrying the error envelope's `meta` object when present
 *     (e.g. `meta.errorCode`), `issuePaths` the fields a 422's
 *     `details.issues` names.
 *   - Network failures reject with the native `TypeError` from `fetch`,
 *     exactly as before — only HTTP-level failures become `ApiError`.
 *   - 401 / 403 / 429 are NOT special-cased: the wrapper throws the same
 *     `ApiError` and performs no redirect, no token refresh, no retry,
 *     no toast. Session expiry handling stays where it always was (the
 *     server redirects document navigations via `src/proxy.ts`; data
 *     calls surface the error to the caller's existing handler). 429
 *     callers can branch on `err.status === 429` for cooldown UX.
 *   - No toast / no global side effect ever originates here. Surfacing
 *     errors stays the call site's responsibility.
 *   - Every request carries a default 15 s `AbortSignal.timeout` so a
 *     stalled response can never hold a query in `isLoading` forever.
 *     Passing `init.signal` (any value, including `null` to opt out)
 *     replaces the default entirely — callers that need a longer
 *     window or their own cancellation own the signal then.
 *
 * Verb helpers `apiGet` / `apiPost` / `apiPut` / `apiPatch` /
 * `apiDelete` JSON-encode an optional body and set `Content-Type:
 * application/json` when a body is present. `init` passes through to
 * `fetch` (e.g. `signal`, `cache`, extra `headers`).
 *
 * Escape hatches (both still satisfy the ESLint rule):
 *   - `apiFetchEnvelope<T, M>` resolves with `{ data, meta }` for the
 *     few callers that read success-side `meta` (pagination totals).
 *   - `apiFetchRaw` is a plain same-origin `fetch` passthrough for call
 *     sites that need the `Response` itself — blob downloads, SSE
 *     streams, manual status branching. No `.ok` check, no unwrap, and
 *     deliberately NO default timeout for a GET or a POST: the Coach chat
 *     stream and other long-lived responses ride this path with their own
 *     signals. A PUT, PATCH or DELETE is a save and gets the default. A
 *     caller that finds the raw `Response` refused passes it to
 *     `throwApiError`, so the refusal reaches its handler as the same
 *     `ApiError` the verb helpers throw.
 */

import { randomId } from "@/lib/random-id";
import { recordErrorId } from "@/lib/errors/error-id";
import { readError } from "./read-error";
import {
  validateResponseContext,
  withRecordFenceHeaders,
} from "./record-fence";
import { readListCap, type ListCap } from "@/lib/api/list-cap-shape";

/** HTTP-level failure from an `/api/...` route — non-OK status. */
export class ApiError extends Error {
  /** HTTP status code of the failed response. */
  readonly status: number;
  /** `meta` object of the error envelope, when the body carried one. */
  readonly meta: Record<string, unknown> | undefined;
  /**
   * The server's request id for this failure: `meta.requestId`, else the
   * `x-request-id` response header, else null (a proxy answered, or an older
   * server). Its first characters are the error id a person reads out.
   */
  readonly requestId: string | null;
  /**
   * The fields a refusal's `details.issues` names (`"value"`, `"measuredAt"`),
   * so a form can mark the one the server refused. Empty when it named none.
   */
  readonly issuePaths: readonly string[];
  /**
   * The idempotency layer's "a request under this key is still running" (a
   * 409 with `X-Idempotent-Replay: false`): nothing was decided, and a retry
   * under the same key replays the first request's answer.
   */
  readonly inFlight: boolean;

  constructor(
    message: string,
    status: number,
    meta?: Record<string, unknown>,
    requestId?: string | null,
    issuePaths: readonly string[] = [],
    inFlight = false,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.meta = meta;
    this.issuePaths = issuePaths;
    this.inFlight = inFlight;
    const fromMeta =
      typeof meta?.requestId === "string" && meta.requestId.length > 0
        ? meta.requestId
        : null;
    this.requestId = fromMeta ?? requestId ?? null;
  }
}

interface Envelope<T, M = Record<string, unknown>> {
  data: T;
  error: string | null;
  meta?: M;
}

/** Throw the `ApiError` for a refused raw `Response` (see `apiFetchRaw`). */
export async function throwApiError(res: Response): Promise<never> {
  throw await readApiError(res);
}

/**
 * The `ApiError` for a refused raw `Response`, for call sites that show the
 * refusal rather than throw it (pass it to `localizedApiError`).
 */
export async function readApiError(res: Response): Promise<ApiError> {
  let meta: Record<string, unknown> | undefined;
  let issuePaths: string[] = [];
  try {
    const json = (await res.clone().json()) as {
      meta?: unknown;
      details?: { issues?: unknown };
    };
    if (json && typeof json.meta === "object" && json.meta !== null) {
      meta = json.meta as Record<string, unknown>;
    }
    const issues = json?.details?.issues;
    if (Array.isArray(issues)) {
      issuePaths = issues.flatMap((issue: { path?: unknown }) =>
        typeof issue?.path === "string" ? [issue.path] : [],
      );
    }
  } catch {
    /* non-JSON body — readError supplies the fallback message */
  }
  const error = new ApiError(
    await readError(res),
    res.status,
    meta,
    res.headers.get("x-request-id"),
    issuePaths,
    res.status === 409 && res.headers.get("x-idempotent-replay") === "false",
  );
  // A server-side failure is worth an id in the session's support info,
  // whether or not the call site ends up showing it.
  if (error.status >= 500 && error.requestId) recordErrorId(error.requestId);
  return error;
}

async function parseEnvelope<T, M>(
  res: Response,
): Promise<Envelope<T, M> | undefined> {
  if (res.status === 204) return undefined;
  const text = await res.text();
  if (text.length === 0) return undefined;
  return JSON.parse(text) as Envelope<T, M>;
}

/** Default per-request timeout for the envelope helpers. */
export const DEFAULT_TIMEOUT_MS = 15_000;

function withDefaultTimeout(init?: RequestInit): RequestInit {
  // An explicit caller signal wins — including `null`, which opts out
  // of any timeout. Only the absent case gets the default so a stalled
  // response cannot park a TanStack query in `isLoading` forever.
  if (init?.signal !== undefined) return init;
  return { ...init, signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS) };
}

/**
 * Same-origin API fetch — resolves with the unwrapped `data` payload,
 * throws {@link ApiError} on a non-OK response.
 */
export async function apiFetch<T = unknown>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const res = validateResponseContext(
    await fetch(path, withRecordFenceHeaders(withDefaultTimeout(init))),
  );
  if (!res.ok) await throwApiError(res);
  const envelope = await parseEnvelope<T, unknown>(res);
  return (envelope === undefined ? undefined : envelope.data) as T;
}

/**
 * Like {@link apiFetch} but resolves with `{ data, meta }` for callers
 * that read success-side `meta` (e.g. pagination totals).
 */
export async function apiFetchEnvelope<
  T = unknown,
  M = Record<string, unknown>,
>(path: string, init?: RequestInit): Promise<{ data: T; meta: M | undefined }> {
  const res = validateResponseContext(
    await fetch(path, withRecordFenceHeaders(withDefaultTimeout(init))),
  );
  if (!res.ok) await throwApiError(res);
  const envelope = await parseEnvelope<T, M>(res);
  return {
    data: (envelope === undefined ? undefined : envelope.data) as T,
    meta: envelope?.meta,
  };
}

/**
 * Plain same-origin `fetch` passthrough for call sites that need the raw
 * `Response` — blob downloads, SSE streams, manual status branching.
 * Performs no `.ok` check and no envelope unwrap. A GET or a POST gets no
 * default timeout (SSE streams and uploads outlive any fixed window). A PUT,
 * PATCH or DELETE does: without one a settings switch stayed locked for as
 * long as the browser waited on a dead connection.
 */
export async function apiFetchRaw(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  // The record-session assertion is attached HERE and not at the ~25 call
  // sites, several of which are record traffic (the Coach SSE stream, the
  // document inbound upload, blob exports). A call site that had to classify
  // itself would be wrong the first time a route changed mode.
  //
  // The echo is validated from headers only — the body is never touched, so an
  // SSE stream and a blob download reach their reader intact.
  const saves = /^(?:PUT|PATCH|DELETE)$/i.test(init?.method ?? "GET");
  return validateResponseContext(
    await fetch(
      path,
      withRecordFenceHeaders(saves ? withDefaultTimeout(init) : init),
    ),
  );
}

function withJsonBody(
  method: string,
  body: unknown,
  init?: RequestInit,
): RequestInit {
  const merged: RequestInit = { ...init, method };
  if (body !== undefined) {
    // `HeadersInit` is a union — a plain object spreads fine, but a
    // `Headers` instance (or entries array) has no enumerable own
    // properties, so `{ ...init.headers }` silently dropped every
    // caller header. `new Headers(...)` normalises all three shapes.
    const headers = new Headers(init?.headers);
    if (!headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    merged.headers = headers;
    merged.body = JSON.stringify(body);
  }
  return merged;
}

/**
 * GET a capped list — resolves with `data` and the envelope's list cap
 * (`meta.truncated` / `meta.limit`), null when the route sent none. The one
 * client reader of the cap; pair it with `ListCapNotice`.
 */
export async function apiGetList<T = unknown>(
  path: string,
  init?: RequestInit,
): Promise<{ data: T; cap: ListCap | null }> {
  const { data, meta } = await apiFetchEnvelope<T>(path, {
    ...init,
    method: "GET",
  });
  return { data, cap: readListCap(meta) };
}

/** GET — resolves with the unwrapped `data` payload. */
export function apiGet<T = unknown>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  return apiFetch<T>(path, { ...init, method: "GET" });
}

/**
 * Attach a per-call `Idempotency-Key` unless the caller already set one.
 *
 * Every `apiHandler` route accepts the header, and the write routes
 * wrapped in `withIdempotency` dedupe on it. A key minted per call covers a
 * transport-level replay of that one request. A second tap on Save is a
 * new call and gets a new key, so a create form sends one key for as long
 * as it is open (`useIdempotentPost`); a caller that sets the header
 * itself always wins.
 */
function withDefaultIdempotencyKey(init: RequestInit): RequestInit {
  const headers = new Headers(init.headers);
  if (!headers.has("Idempotency-Key")) {
    headers.set("Idempotency-Key", randomId());
  }
  return { ...init, headers };
}

/** POST with optional JSON body — resolves with the unwrapped `data`. */
export function apiPost<T = unknown>(
  path: string,
  body?: unknown,
  init?: RequestInit,
): Promise<T> {
  return apiFetch<T>(
    path,
    withDefaultIdempotencyKey(withJsonBody("POST", body, init)),
  );
}

/** PUT with optional JSON body — resolves with the unwrapped `data`. */
export function apiPut<T = unknown>(
  path: string,
  body?: unknown,
  init?: RequestInit,
): Promise<T> {
  return apiFetch<T>(path, withJsonBody("PUT", body, init));
}

/** PATCH with optional JSON body — resolves with the unwrapped `data`. */
export function apiPatch<T = unknown>(
  path: string,
  body?: unknown,
  init?: RequestInit,
): Promise<T> {
  return apiFetch<T>(
    path,
    withDefaultIdempotencyKey(withJsonBody("PATCH", body, init)),
  );
}

/** DELETE with optional JSON body — resolves with the unwrapped `data`. */
export function apiDelete<T = unknown>(
  path: string,
  body?: unknown,
  init?: RequestInit,
): Promise<T> {
  return apiFetch<T>(path, withJsonBody("DELETE", body, init));
}
