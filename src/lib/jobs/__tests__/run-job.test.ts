/**
 * Unit tests for the job-outcome spine.
 *
 * The whole point of `runJob` is that an `ok: false` outcome reaches pg-boss
 * as a failed job. That is a behaviour claim, not a typing one, and it is the
 * claim the retention cleanups now depend on — so it is pinned here: the
 * failure is reported once with the handler's own facts, it rethrows, and a
 * handler that throws on its own is passed through untouched rather than
 * rewrapped into a stack that points at this file.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Job } from "pg-boss";

const reportWorkerError = vi.fn();

vi.mock("../report-worker-error", () => ({
  reportWorkerError: (...a: unknown[]) => reportWorkerError(...a),
}));

// v1.42 — the failed run's own line and the streak behind it.
const emitSignal = vi.fn();
const readConsecutiveRunFailures = vi.fn(async (_queue: string) => 2);
vi.mock("@/lib/logging/signal", () => ({
  emitSignal: (...a: unknown[]) => emitSignal(...a),
}));
vi.mock("../job-failures", async () => ({
  ...(await vi.importActual<typeof import("../job-failures")>(
    "../job-failures",
  )),
  readConsecutiveRunFailures: (q: string) => readConsecutiveRunFailures(q),
}));

import { jobDone, jobFailed } from "../job-outcome";
import { JobFailure, runJob } from "../run-job";

const noJobs: Job<object>[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  reportWorkerError.mockResolvedValue(undefined);
});

describe("runJob", () => {
  it("returns a bounded useful result and reports nothing on success", async () => {
    const wrapped = runJob("rate-limit-cleanup", async () =>
      jobDone({ outcome: "useful", deleted: 12 }),
    );

    await expect(wrapped(noJobs)).resolves.toEqual({
      ok: true,
      did: { outcome: "useful", deleted: 12 },
    });
    expect(reportWorkerError).not.toHaveBeenCalled();
  });

  it("returns a durable clean-zero result when there was nothing to do", async () => {
    const wrapped = runJob("mood-reminder-cleanup", async () =>
      jobDone({ outcome: "clean_zero", deleted: 0 }),
    );

    await expect(wrapped(noJobs)).resolves.toEqual({
      ok: true,
      did: { outcome: "clean_zero", deleted: 0 },
    });
    expect(reportWorkerError).not.toHaveBeenCalled();
  });

  it("preserves an honest bounded partial outcome", async () => {
    const wrapped = runJob("google-health-sync", async () =>
      jobDone({
        outcome: "partial",
        users_complete: 2,
        users_partial: 1,
        users_failed: 1,
      }),
    );

    await expect(wrapped(noJobs)).resolves.toEqual({
      ok: true,
      did: {
        outcome: "partial",
        users_complete: 2,
        users_partial: 1,
        users_failed: 1,
      },
    });
    expect(reportWorkerError).not.toHaveBeenCalled();
  });

  it("refuses to persist credentials on success, without failing the finished run", async () => {
    const wrapped = runJob("google-health-sync", async () =>
      jobDone({
        refresh_token: "private-token",
        processed: 2,
      } as unknown as Record<string, string>),
    );

    // The run's work is done: the result keeps what the contract allows and
    // drops the rest, and the drop is an error-level signal naming the key.
    await expect(wrapped(noJobs)).resolves.toEqual({
      ok: true,
      did: { processed: 2 },
    });
    expect(emitSignal).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "job.outcome.fact_invalid",
        level: "error",
        meta: { queue: "google-health-sync", key: "refresh_token" },
      }),
    );
    expect(JSON.stringify(emitSignal.mock.calls)).not.toContain(
      "private-token",
    );
    expect(reportWorkerError).not.toHaveBeenCalled();
  });

  it("does not fail a finished run over a fact that is not a whole number (#1271)", async () => {
    // The nightly measurements check reported its bloat factor, a ratio such
    // as 1.3, as a fact. The validation refused it after the VACUUM had run,
    // so every run failed and pg-boss retried finished work.
    const wrapped = runJob("measurement-maintenance", async () =>
      jobDone({ processed: 3, duration_ms: 12.5, dead_rows: 40 }),
    );

    await expect(wrapped(noJobs)).resolves.toEqual({
      ok: true,
      did: { processed: 3, dead_rows: 40 },
    });
    expect(emitSignal).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "job.outcome.fact_invalid",
        meta: { queue: "measurement-maintenance", key: "duration_ms" },
      }),
    );
  });

  it("rethrows a failed outcome so pg-boss records a failed job", async () => {
    const cause = new Error("statement timeout");
    const wrapped = runJob("push-attempt-cleanup", async () =>
      jobFailed("push-attempt cleanup failed", cause, { deleted: 0 }),
    );

    await expect(wrapped(noJobs)).rejects.toBeInstanceOf(JobFailure);
    await expect(wrapped(noJobs)).rejects.toThrow(
      "push-attempt-cleanup: push-attempt cleanup failed",
    );
  });

  it("reports the failure with the handler's own facts and the cause", async () => {
    const cause = new Error("statement timeout");
    const wrapped = runJob("push-attempt-cleanup", async () =>
      jobFailed("push-attempt cleanup failed", cause, { deleted: 0 }),
    );

    await expect(wrapped(noJobs)).rejects.toThrow();

    expect(reportWorkerError).toHaveBeenCalledTimes(1);
    const [queue, error, meta] = reportWorkerError.mock.calls[0];
    expect(queue).toBe("push-attempt-cleanup");
    expect(error).toBeInstanceOf(JobFailure);
    expect(meta).toEqual({ deleted: 0, cause: "statement timeout" });
  });

  it("carries the thrown error's stack instead of its own frame", async () => {
    const cause = new Error("statement timeout");
    cause.stack = "Error: statement timeout\n    at deleteMany (prisma.ts:1:1)";
    const wrapped = runJob("mcp-token-cleanup", async () =>
      jobFailed("mcp-token cleanup failed", cause),
    );

    const failure = await wrapped(noJobs).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(JobFailure);
    expect((failure as JobFailure).stack).toContain("at deleteMany");
    expect((failure as JobFailure).cause).toBe(cause);
  });

  it("reports a throwing handler once and passes its error through untouched", async () => {
    const thrown = new Error("cohort discovery failed");
    const wrapped = runJob("withings-sync", async () => {
      throw thrown;
    });

    await expect(wrapped(noJobs)).rejects.toBe(thrown);
    // Most handlers only throw; unreported here, their crashes reached no
    // error tracker at all.
    expect(reportWorkerError).toHaveBeenCalledExactlyOnceWith(
      "withings-sync",
      thrown,
    );
  });

  it("hands the batch to the handler unchanged", async () => {
    const handler = vi.fn(async () => jobDone({ jobs: 2 }));
    const jobs = [
      { id: "a", data: { userId: "u1" } },
      { id: "b", data: { userId: "u2" } },
    ] as unknown as Job<{ userId: string }>[];

    await runJob("data-arrival", handler)(jobs);

    expect(handler).toHaveBeenCalledWith(jobs);
  });
});

describe("runJob observation (#1031)", () => {
  it("runs every handler inside the job observer, so a long or expired job leaves a log line", async () => {
    const observer = await import("../job-observer");
    const observe = vi.spyOn(observer, "observeJob");
    const jobs = [
      { id: "j-1", expireInSeconds: 900 },
    ] as unknown as Job<object>[];
    const wrapped = runJob("dense-intraday-retention", async () =>
      jobDone({ days_consolidated: 1 }),
    );

    await wrapped(jobs);

    expect(observe).toHaveBeenCalledWith(
      "dense-intraday-retention",
      jobs,
      expect.any(Function),
    );
    observe.mockRestore();
  });
});

describe("runJob failure signal (v1.42)", () => {
  it("emits job.run.failed at error with the queue's streak for a failed outcome", async () => {
    const wrapped = runJob("environment-fetch", async () =>
      jobFailed("fetch_failed", new Error("open-meteo 503")),
    );
    await expect(wrapped(noJobs)).rejects.toBeInstanceOf(JobFailure);
    expect(readConsecutiveRunFailures).toHaveBeenCalledWith(
      "environment-fetch",
    );
    expect(emitSignal).toHaveBeenCalledTimes(1);
    expect(emitSignal.mock.calls[0][0]).toMatchObject({
      action: "job.run.failed",
      level: "error",
      meta: {
        queue: "environment-fetch",
        reason: "fetch_failed",
        consecutiveFailures: 2,
      },
    });
  });

  it("emits it for a handler that throws, and still rethrows the original error", async () => {
    const original = new Error("boom");
    const wrapped = runJob("data-backup", async () => {
      throw original;
    });
    await expect(wrapped(noJobs)).rejects.toBe(original);
    expect(emitSignal.mock.calls[0][0]).toMatchObject({
      action: "job.run.failed",
      level: "error",
      meta: { queue: "data-backup", reason: "handler_threw" },
      error: original,
    });
  });

  it("emits nothing for a successful run", async () => {
    const wrapped = runJob("rate-limit-cleanup", async () =>
      jobDone({ deleted: 1 }),
    );
    await wrapped(noJobs);
    expect(emitSignal).not.toHaveBeenCalled();
  });
});
