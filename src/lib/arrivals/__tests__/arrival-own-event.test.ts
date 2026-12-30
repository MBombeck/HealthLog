/**
 * The arrival spine and the morning-refresh trigger name their actions on an
 * event of their own, never on the event of the request that wrote the rows.
 *
 * Started detached, an `annotate({ action })` on the request's event is
 * dropped, and its meta lands there without a namespace. Both functions
 * therefore open a background event, so `arrival.<kind>.emitted|skipped` and
 * `daily.morning_refresh.*` stay visible and the request keeps its own name
 * and meta.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WideEvent } from "@/lib/logging/types";

const emitted = vi.hoisted(() => [] as WideEvent[]);
vi.mock("@/lib/logging/transports", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logging/transports")>()),
  emitIfSampled: (event: WideEvent) => {
    emitted.push(event);
  },
}));
const sendMock = vi.fn(async () => "job-1");
vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: () => ({ send: sendMock }),
}));
vi.mock("@/lib/jobs/morning-digest-refresh-shared", () => ({
  enqueueMorningDigestRefresh: vi.fn(async () => undefined),
}));
vi.mock("@/lib/modules/gate", () => ({ resolveModuleMap: async () => ({}) }));
vi.mock("@/lib/tz/resolver", () => ({
  resolveUserTimezone: async () => "Europe/Berlin",
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: async () => ({ morningDigestRefreshedOn: null }) },
  },
}));

import { settleBackgroundTasks } from "@/lib/logging/background-tasks";
import { annotate, eventStorage } from "@/lib/logging/context";
import { WideEventBuilder } from "@/lib/logging/event-builder";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

import { emitDataArrival } from "../emit-shared";
import { maybeEnqueueMorningRefresh } from "@/lib/daily/morning-refresh-trigger";

const NOW = new Date("2026-07-14T14:30:00.000Z");

/** Run `start` the way an ingest does, inside a request event, and settle. */
async function fromRequest(start: () => Promise<unknown>) {
  const request = new WideEventBuilder();
  await eventStorage.run(request, async () => {
    annotate({ action: { name: "measurement.batch.ingest" } });
    fireAndForget(start, { action: "test.start" });
    await settleBackgroundTasks();
  });
  return request.toJSON();
}

const actions = () => emitted.map((e) => e.action?.name);

beforeEach(() => {
  emitted.length = 0;
  sendMock.mockClear();
});

describe("emitDataArrival", () => {
  it("names a salient arrival on its own event and leaves the request alone", async () => {
    const request = await fromRequest(() =>
      emitDataArrival({
        userId: "u1",
        kind: "weight",
        newestSampleAt: new Date(NOW.getTime() - 60_000),
        insertedCount: 1,
        source: "batch",
        now: NOW,
      }),
    );
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(actions()).toEqual(["arrival.weight.emitted"]);
    expect(emitted[0].background?.task_name).toBe("arrival.emit");
    // Joined to the request by its trace id, and nothing else.
    expect(emitted[0].trace_id).toBe(request.trace_id);
    expect(emitted[0].request_id).not.toBe(request.request_id);
    expect(request.action?.name).toBe("measurement.batch.ingest");
    expect(request.meta?.source).toBeUndefined();
  });

  it("says when a delegate wrote the rows, and only then", async () => {
    for (const origin of ["delegate", "guardian"] as const) {
      const request = new WideEventBuilder();
      request.setAuth({
        user_id: "a1",
        user_role: "USER",
        auth_method: "session",
      });
      request.setProviderWorkAuthority({
        origin,
        recordUserId: "u1",
        actorUserId: "a1",
        grantId: "g1",
      });
      await eventStorage.run(request, () =>
        emitDataArrival({
          userId: "u1",
          kind: "weight",
          newestSampleAt: new Date(NOW.getTime() - 60_000),
          insertedCount: 1,
          source: "manual",
          now: NOW,
        }),
      );
    }
    const payloads = sendMock.mock.calls.map(
      (call) => (call as unknown[])[1] as { delegated?: true },
    );
    expect(payloads.map((p) => p.delegated)).toEqual([true, undefined]);
  });

  it("opens no event for a backfill and leaves its reason on the request, by kind", async () => {
    const backfill = (kind: "weight" | "blood_pressure") =>
      emitDataArrival({
        userId: "u1",
        kind,
        newestSampleAt: new Date("2020-01-01T08:00:00.000Z"),
        insertedCount: 3,
        source: "import",
        now: NOW,
      });
    const request = await fromRequest(async () => {
      await backfill("weight");
      await backfill("blood_pressure");
    });
    expect(sendMock).not.toHaveBeenCalled();
    expect(emitted).toEqual([]);
    expect(request.action?.name).toBe("measurement.batch.ingest");
    expect(request.meta?.reason).toBeUndefined();
    const reason = (kind: string) =>
      (request.meta?.[`arrival_skipped.${kind}`] as { reason?: string })
        ?.reason;
    // A batch of two kinds reports both, not whichever finished last.
    expect(reason("weight")).toBe("backfill");
    expect(reason("blood_pressure")).toBe("backfill");
  });
});

describe("maybeEnqueueMorningRefresh", () => {
  it("opens no event for a write without sleep and leaves the request alone", async () => {
    const request = await fromRequest(() =>
      maybeEnqueueMorningRefresh("u1", [], NOW),
    );
    expect(emitted).toEqual([]);
    expect(request.meta?.reason).toBeUndefined();
  });

  it("names its gate on its own event, and the sleep arrival on another", async () => {
    const request = await fromRequest(() =>
      maybeEnqueueMorningRefresh(
        "u1",
        [new Date("2026-07-14T04:00:00.000Z")],
        NOW,
      ),
    );
    expect(actions()).toContain("daily.morning_refresh.triggered");
    expect(actions()).toContain("arrival.sleep_night.emitted");
    expect(request.action?.name).toBe("measurement.batch.ingest");
    expect(request.meta?.local_date).toBeUndefined();
  });
});
