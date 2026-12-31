/**
 * The shared score-row helpers: which day a score belongs to, the timestamp
 * its row carries, how a row is written, confirmed and taken back, and the
 * cohort tally of `runScoreBatch`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const annotateMock = vi.fn();
vi.mock("@/lib/logging/context", () => ({
  annotate: (...args: unknown[]) => annotateMock(...args),
}));

/**
 * The post-mutation tail talks to the real database, and this file does not.
 *
 * `storeScoreRow` routes every stored score through
 * `afterMeasurementMutation`, which reads the `@/lib/db` singleton rather than
 * the client the caller injected. A unit test that hands in a fake Prisma
 * therefore still opened a socket to a Postgres the unit job does not run: the
 * attempt failed with ECONNREFUSED a few hundred milliseconds later and both
 * legs logged on the way out, after the test that started them had ended. A
 * console write that lands while the worker is closing its RPC channel fails
 * the whole run with `EnvironmentTeardownError: Closing rpc while
 * "onUserConsoleLog" was pending` — four of nine unit-suite failures in thirty
 * days, every one of them with all tests green. Stubbing the tail removes the
 * doomed I/O rather than the log line, and the call it made by accident is
 * asserted below instead.
 */
vi.mock("@/lib/rollups/after-measurement-mutation", () => ({
  afterMeasurementMutation: vi.fn(async () => {}),
}));

import { userDayKey } from "@/lib/tz/format";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import {
  lastFinishedDay,
  runScoreBatch,
  scoreDayOf,
  scoreMeasuredAt,
  storeScoreRow,
} from "../score-row";

beforeEach(() => vi.clearAllMocks());

describe("the scored day", () => {
  it("is the person's yesterday, not the server's", () => {
    // 23:30 on June 1 in New York is already June 2 in UTC.
    const now = new Date("2026-06-02T03:30:00Z");
    expect(lastFinishedDay(now, "UTC")).toBe("2026-06-01");
    expect(lastFinishedDay(now, "America/New_York")).toBe("2026-05-31");
    expect(lastFinishedDay(now, "Pacific/Auckland")).toBe("2026-06-01");
  });

  it("is 23 or 25 hours long when the clocks change", () => {
    const hours = (key: string) => {
      const day = scoreDayOf(key, "Europe/Berlin");
      return (day.end.getTime() - day.start.getTime()) / 3_600_000;
    };
    expect(hours("2026-03-29")).toBe(23);
    expect(hours("2026-10-25")).toBe(25);
    expect(hours("2026-06-01")).toBe(24);
  });

  it("stamps the row on a moment that is that day in UTC and locally", () => {
    for (const tz of [
      "Pacific/Pago_Pago",
      "America/New_York",
      "Europe/Berlin",
      "Pacific/Auckland",
      "Pacific/Kiritimati",
    ]) {
      const at = scoreMeasuredAt("2026-01-15", tz);
      expect(at.toISOString().slice(0, 10)).toBe("2026-01-15");
      expect(userDayKey(at, tz)).toBe("2026-01-15");
    }
    expect(scoreMeasuredAt("2026-06-01", "Europe/Berlin").toISOString()).toBe(
      "2026-06-01T12:00:00.000Z",
    );
  });
});

describe("storeScoreRow", () => {
  const READ_AT = new Date("2026-06-02T07:00:00Z");
  const KEY = {
    userId_type_source_externalId: {
      userId: "u1",
      type: "RECOVERY_SCORE",
      source: "COMPUTED",
      externalId: "recovery:2026-06-01",
    },
  };

  function store(
    row: {
      value: number;
      deletedAt: Date | null;
      deletedByPersonAt?: Date;
      statsComputedAt?: Date | null;
      timeZone?: string | null;
    } | null,
    score: number | null,
    impulse?: "changed" | "unchanged",
    mayRemove = async () => true,
  ) {
    const existing = row && {
      statsComputedAt: new Date("2026-06-02T03:00:00Z"),
      updatedAt: new Date("2026-06-02T03:00:01Z"),
      deletedByPersonAt: null,
      timeZone: "Europe/Berlin",
      ...row,
    };
    const upsert = vi.fn().mockResolvedValue({});
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const update = vi.fn().mockResolvedValue({});
    const prisma = {
      measurement: {
        findUnique: vi.fn().mockResolvedValue(existing),
        upsert,
        update,
        updateMany,
      },
    } as unknown as Parameters<typeof storeScoreRow>[0];
    const outcome = storeScoreRow(prisma, {
      userId: "u1",
      type: "RECOVERY_SCORE",
      externalIdPrefix: "recovery:",
      day: { key: "2026-06-01", tz: "Europe/Berlin" },
      readAt: READ_AT,
      score,
      impulse,
      mayRemove,
    });
    return { outcome, upsert, update, updateMany };
  }

  it("writes a new score, stamped with the moment its inputs were read", async () => {
    const { outcome, upsert } = store(null, 77);
    expect(await outcome).toBe("stored");
    const arg = upsert.mock.calls[0][0];
    expect(arg.where).toEqual(KEY);
    expect(arg.create).toMatchObject({
      value: 77,
      unit: "score",
      externalId: "recovery:2026-06-01",
      measuredAt: new Date("2026-06-01T12:00:00.000Z"),
      statsComputedAt: READ_AT,
    });
    // A score row is a Measurement like any other: its rollup bucket and the
    // read caches follow on the tick that wrote it. A past day asks for no
    // new status note.
    expect(afterMeasurementMutation).toHaveBeenCalledWith(
      "u1",
      [
        {
          type: "RECOVERY_SCORE",
          measuredAt: new Date("2026-06-01T12:00:00.000Z"),
        },
      ],
      { source: "sync", label: "score", invalidateStatus: false },
    );
  });

  it("lets the status notes follow the newest day only", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-02T07:00:00Z") });
    try {
      await store(null, 77).outcome;
    } finally {
      vi.useRealTimers();
    }
    expect(vi.mocked(afterMeasurementMutation).mock.calls[0][2]).toMatchObject({
      invalidateStatus: true,
    });
  });

  it("only confirms a score that came out as before", async () => {
    const { outcome, upsert, update } = store(
      { value: 77, deletedAt: null },
      77,
    );
    expect(await outcome).toBe("unchanged");
    expect(upsert).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledWith({
      where: KEY,
      data: { timeZone: "Europe/Berlin", statsComputedAt: READ_AT },
    });
    expect(afterMeasurementMutation).not.toHaveBeenCalled();
  });

  it("takes a score back when the day no longer has one", async () => {
    const { outcome, update } = store({ value: 77, deletedAt: null }, null);
    expect(await outcome).toBe("removed");
    expect(update.mock.calls[0][0].data).toMatchObject({
      deletedAt: expect.any(Date),
      syncVersion: { increment: 1 },
    });
    expect(afterMeasurementMutation).toHaveBeenCalledTimes(1);
  });

  it("keeps a score nothing says should go", async () => {
    const { outcome, update, updateMany } = store(
      { value: 77, deletedAt: null },
      null,
      undefined,
      async () => false,
    );
    expect(await outcome).toBe("kept");
    expect(update).not.toHaveBeenCalled();
    expect(updateMany.mock.calls[0][0].data).toEqual({
      statsComputedAt: READ_AT,
    });
    expect(afterMeasurementMutation).not.toHaveBeenCalled();
  });

  it("leaves a score the person deleted deleted, with its number current", async () => {
    const gone = new Date("2026-06-02T06:00:00Z");
    const { outcome, upsert, update } = store(
      { value: 77, deletedAt: gone, deletedByPersonAt: gone },
      60,
    );
    expect(await outcome).toBe("none");
    expect(upsert).not.toHaveBeenCalled();
    expect(update.mock.calls[0][0].data).toEqual({
      value: 60,
      timeZone: "Europe/Berlin",
      statsComputedAt: READ_AT,
    });
  });

  it("clears a mark even when the impulse did not change", async () => {
    const { outcome, update } = store(
      { value: 77, deletedAt: null, statsComputedAt: new Date(1) },
      77,
      "unchanged",
    );
    expect(await outcome).toBe("unchanged");
    expect(update.mock.calls[0][0].data).toMatchObject({
      statsComputedAt: READ_AT,
    });
  });

  it("files a day under the zone it was read in, and leaves its stamp", async () => {
    const { outcome, update } = store(
      { value: 77, deletedAt: null, timeZone: null },
      77,
      "unchanged",
    );
    expect(await outcome).toBe("unchanged");
    expect(update.mock.calls[0][0].data).toEqual({
      timeZone: "Europe/Berlin",
      statsComputedAt: new Date("2026-06-02T03:00:00Z"),
    });
  });

  it("brings a score back that was taken back before", async () => {
    const { outcome, upsert } = store({ value: 77, deletedAt: new Date() }, 77);
    expect(await outcome).toBe("stored");
    expect(upsert.mock.calls[0][0].update).toMatchObject({
      value: 77,
      deletedAt: null,
      syncVersion: { increment: 1 },
    });
  });

  it("writes nothing for a day that never had a score and has none", async () => {
    const { outcome, upsert, update } = store(null, null);
    expect(await outcome).toBe("none");
    expect(upsert).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("moves a strain row with its impulse, not with the number alone", async () => {
    const same = store({ value: 77, deletedAt: null }, 77, "unchanged");
    expect(await same.outcome).toBe("unchanged");
    expect(same.update).not.toHaveBeenCalled();
    const moved = store({ value: 77, deletedAt: null }, 77, "changed");
    expect(await moved.outcome).toBe("stored");
  });
});

describe("runScoreBatch", () => {
  const NOW = new Date("2026-06-02T03:00:00Z");

  it("tallies stored vs insufficient and annotates", async () => {
    const persist = vi
      .fn()
      .mockResolvedValueOnce({ outcome: "stored" })
      .mockResolvedValueOnce({ outcome: "insufficient" })
      .mockResolvedValueOnce({ outcome: "stored" });

    const result = await runScoreBatch(
      ["a", "b", "c"],
      NOW,
      persist,
      "insights.recovery.compute",
    );

    expect(result).toEqual({
      considered: 3,
      stored: 2,
      insufficient: 1,
      errored: 0,
    });
    expect(annotateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: expect.objectContaining({ name: "insights.recovery.compute" }),
      }),
    );
  });

  it("counts a per-user error and keeps processing the cohort", async () => {
    const persist = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({ outcome: "stored" });

    const result = await runScoreBatch(["a", "b"], NOW, persist, "x.compute");

    expect(result).toEqual({
      considered: 2,
      stored: 1,
      insufficient: 0,
      errored: 1,
    });
  });

  it("passes the run `now` through to the persist function", async () => {
    const persist = vi.fn().mockResolvedValue({ outcome: "stored" });
    await runScoreBatch(["a"], NOW, persist, "x.compute");
    expect(persist).toHaveBeenCalledWith("a", NOW);
  });
});
