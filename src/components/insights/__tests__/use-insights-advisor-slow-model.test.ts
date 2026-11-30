/**
 * #1499 — a regenerate on a slow model ends on the briefing, not on a
 * timeout.
 *
 * A self-hoster's regenerate ended in the browser after 45 s while the server
 * kept generating and answered 200 after 108 s. Nothing in the app waits only
 * 45 s; a proxy in front of it closed the request. The client read that as a
 * failure, and a settle that did start watched for only ten polls.
 *
 * The fake server below generates for a fixed time from the moment the POST
 * arrives and keeps going whatever happens to the connection, as the route
 * does. Its GET serves the old briefing until the generation is done and the
 * new one after. The client half runs the hook's own pieces in the hook's
 * order: the baseline read, the forced POST, `beginAdvisorSettle`, and the
 * bounded poll decided by `nextAdvisorPollInterval` / `resolveAdvisorSettle`
 * over a real QueryClient.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";

const apiFetchRaw = vi.fn();

vi.mock("@/lib/api/api-fetch", () => ({
  apiFetchRaw: (...a: unknown[]) => apiFetchRaw(...a),
}));

import {
  ADVISOR_REVALIDATE_POLL_MS,
  advisorReadPath,
  beginAdvisorSettle,
  ensureAdvisorBaseline,
  fetchAdvisor,
  forceAdvisorTimeoutMs,
  holdAdvisorWarmForSettle,
  nextAdvisorPollInterval,
  releaseAdvisorWarmHold,
  resolveAdvisorSettle,
  type AdvisorFetchResult,
  type AdvisorSettleState,
} from "../use-insights-advisor";
import { queryKeys } from "@/lib/query-keys";
import { pollAttemptCount } from "@/lib/queries/refetch-interval";

function briefing(paragraph: string) {
  return {
    paragraph,
    signalsOfDay: [
      {
        sourceMetric: "weight",
        tone: "good",
        headline: "Weight steady",
        nudge: "Keep weighing in.",
        delta: null,
      },
    ],
    keyFindings: [
      {
        tone: "info",
        headline: "Weight steady",
        detail: "Within your usual range.",
        delta: null,
        sourceWindow: "30d",
        sourceMetric: "weight",
      },
    ],
  };
}

const OLD = briefing("Yesterday's briefing.");
const FRESH = briefing("Today's briefing.");

function ok(data: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({ data }),
  } as unknown as Response;
}

type Cut = { afterMs: number; as: "gateway-timeout" | "connection-reset" };

/**
 * The route: the POST generates for `generationMs` and writes the cache when
 * done, even after the connection is gone. `cut` is a proxy in front of it.
 */
/**
 * The reads that would have asked for a warm while the inline generation was
 * still running: the GET of a stale cache enqueues one unless it carries
 * `?warm=0`.
 */
let warmsBesideGeneration = 0;

function fakeServer(generationMs: number, cut?: Cut) {
  const t0 = Date.now();
  let cachedAt = new Date(t0 - 86_400_000).toISOString();
  let current = OLD;
  let generating = false;
  apiFetchRaw.mockImplementation(
    (url: string, init: { method: string; signal: AbortSignal }) => {
      if (init.method === "GET") {
        if (generating && !url.endsWith("?warm=0")) warmsBesideGeneration++;
        return Promise.resolve(
          ok({
            insights: { dailyBriefing: current },
            cached: true,
            cachedAt,
            revalidating: false,
            generationFailed: false,
          }),
        );
      }
      generating = true;
      setTimeout(() => {
        generating = false;
        current = FRESH;
        cachedAt = new Date().toISOString();
      }, generationMs);
      return new Promise<Response>((resolve, reject) => {
        const answer = setTimeout(
          () =>
            resolve(ok({ insights: { dailyBriefing: FRESH }, cached: false })),
          generationMs,
        );
        init.signal.addEventListener("abort", () => {
          clearTimeout(answer);
          reject(new DOMException("aborted", "AbortError"));
        });
        if (cut) {
          setTimeout(() => {
            clearTimeout(answer);
            if (cut.as === "gateway-timeout") {
              resolve({
                ok: false,
                status: 504,
                text: async () => "<html>Gateway Timeout</html>",
              } as unknown as Response);
            } else {
              reject(new TypeError("Failed to fetch"));
            }
          }, cut.afterMs);
        }
      });
    },
  );
}

async function until<T>(promise: Promise<T>): Promise<T> {
  let done = false;
  let value: T | undefined;
  void promise.then((v) => {
    done = true;
    value = v;
  });
  while (!done) await vi.advanceTimersByTimeAsync(1_000);
  return value as T;
}

/** What the page shows once the regenerate is over, and how it ended. */
async function regenerate(
  responseTimeoutMs: number | null,
  settleOverride?: (s: AdvisorSettleState) => AdvisorSettleState,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const key = queryKeys.insightsAdvisor();
  const read = () =>
    queryClient.fetchQuery({
      queryKey: key,
      queryFn: () => fetchAdvisor(),
      staleTime: 0,
    });
  const count = () => {
    const state = queryClient.getQueryCache().find({ queryKey: key })?.state;
    return state ? pollAttemptCount(state) : 0;
  };

  await ensureAdvisorBaseline(queryClient);
  const startedAt = Date.now();
  const result = await until(fetchAdvisor({ force: true, responseTimeoutMs }));

  if (result.payload) {
    queryClient.setQueryData(key, result);
    return { outcome: "fresh", shown: result.payload.dailyBriefing };
  }
  expect(result.outcome).toBe("timeout");

  let settling = beginAdvisorSettle(
    queryClient.getQueryData<AdvisorFetchResult>(key),
    count(),
    responseTimeoutMs,
    Date.now() - startedAt,
  );
  if (settleOverride) settling = settleOverride(settling);
  holdAdvisorWarmForSettle(settling);

  for (;;) {
    const resolution = resolveAdvisorSettle(
      settling,
      queryClient.getQueryData<AdvisorFetchResult>(key)?.payload,
      count(),
    );
    if (resolution) {
      releaseAdvisorWarmHold();
      return {
        outcome: resolution,
        shown:
          queryClient.getQueryData<AdvisorFetchResult>(key)?.payload
            ?.dailyBriefing ?? null,
      };
    }
    const interval = nextAdvisorPollInterval(false, count(), settling);
    if (interval === false) throw new Error("poll stopped without a verdict");
    await vi.advanceTimersByTimeAsync(interval);
    await read();
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-24T06:57:20.000Z"));
  apiFetchRaw.mockReset();
  releaseAdvisorWarmHold();
  warmsBesideGeneration = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("regenerate on a slow model (#1499)", () => {
  it("shows the briefing when a proxy answers 504 at 45 s and the server finishes at 108 s", async () => {
    fakeServer(108_000, { afterMs: 45_000, as: "gateway-timeout" });
    const end = await regenerate(60_000);
    expect(end.outcome).toBe("fresh");
    expect(end.shown).toEqual(FRESH);
  });

  it("shows the briefing when a proxy drops the connection instead", async () => {
    fakeServer(108_000, { afterMs: 45_000, as: "connection-reset" });
    const end = await regenerate(60_000);
    expect(end.outcome).toBe("fresh");
    expect(end.shown).toEqual(FRESH);
  });

  it("keeps watching for as long as the server may still run after an early cut", async () => {
    // 45 s cut, a generation near the end of the server's own bound.
    const generationMs = forceAdvisorTimeoutMs(60_000) - 30_000;
    fakeServer(generationMs, { afterMs: 45_000, as: "gateway-timeout" });
    const end = await regenerate(60_000);
    expect(end.outcome).toBe("fresh");
    expect(end.shown).toEqual(FRESH);
  });

  it("gave up on that run under the old ten-poll ceiling", async () => {
    // The control: the same timeline with the fixed ceiling ends as a
    // failure, which is the gap the per-settle budget closes.
    const generationMs = forceAdvisorTimeoutMs(60_000) - 30_000;
    fakeServer(generationMs, { afterMs: 45_000, as: "gateway-timeout" });
    const end = await regenerate(60_000, (s) => ({
      ...s,
      maxAttempts: undefined,
    }));
    expect(end.outcome).toBe("settle-failed");
    expect(end.shown).toEqual(OLD);
  });

  it("shows the briefing when the browser's own deadline passes first", async () => {
    fakeServer(forceAdvisorTimeoutMs(60_000) + 60_000);
    const end = await regenerate(60_000);
    expect(end.outcome).toBe("fresh");
    expect(end.shown).toEqual(FRESH);
  });

  it("settles on reads that never start a warm beside the generation (#1719)", async () => {
    // The longest settle: a cut at 45 s and a generation near the server's
    // own bound, so the polls run well past the warm's 360 s singleton.
    const generationMs = forceAdvisorTimeoutMs(60_000) - 30_000;
    expect(generationMs).toBeGreaterThan(360_000);
    fakeServer(generationMs, { afterMs: 45_000, as: "gateway-timeout" });
    const end = await regenerate(60_000);
    expect(end.outcome).toBe("fresh");
    const reads = apiFetchRaw.mock.calls.filter(
      ([, init]) => (init as { method: string }).method === "GET",
    );
    expect(reads.length).toBeGreaterThan(10);
    expect(warmsBesideGeneration).toBe(0);
    // The baseline read before the regenerate is an ordinary read, and the
    // settle's resolution gives the next one back its warm.
    expect(reads[0]?.[0]).toBe("/api/insights/generate");
    expect(advisorReadPath()).toBe("/api/insights/generate");
  });

  it("lets the read-only hold lapse after the settle's last poll", () => {
    const now = Date.now();
    holdAdvisorWarmForSettle({ maxAttempts: 4 }, now);
    expect(advisorReadPath(now)).toBe("/api/insights/generate?warm=0");
    expect(advisorReadPath(now + 5 * ADVISOR_REVALIDATE_POLL_MS - 1)).toBe(
      "/api/insights/generate?warm=0",
    );
    expect(advisorReadPath(now + 5 * ADVISOR_REVALIDATE_POLL_MS)).toBe(
      "/api/insights/generate",
    );
  });

  it("still takes an answer that arrives in time directly", async () => {
    fakeServer(108_000);
    const end = await regenerate(60_000);
    expect(end.outcome).toBe("fresh");
    expect(end.shown).toEqual(FRESH);
  });
});

describe("fetchAdvisor — what counts as a timeout", () => {
  it.each([408, 502, 504, 524])(
    "reads a %i on the regenerate as a timeout",
    async (status) => {
      apiFetchRaw.mockResolvedValue({
        ok: false,
        status,
        text: async () => "",
      } as unknown as Response);
      await expect(fetchAdvisor({ force: true })).resolves.toEqual({
        payload: null,
        outcome: "timeout",
      });
    },
  );

  it("still fails a read that meets a gateway error", async () => {
    apiFetchRaw.mockResolvedValue({
      ok: false,
      status: 504,
      text: async () => "",
    } as unknown as Response);
    await expect(fetchAdvisor()).rejects.toThrow("HTTP 504");
  });

  it("still fails a read whose connection drops", async () => {
    apiFetchRaw.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(fetchAdvisor()).rejects.toThrow(TypeError);
  });
});
