/**
 * v1.42 — the exact-duplicate prefilter, the `folded_window` guard, and what
 * a batch of duplicates only no longer sets off.
 *
 * The route runs against an in-memory `measurements` table and a reconciler
 * stand-in that answers from it the way `reconcileExternalMeasurement` does
 * for samples (external and natural identity, live or tombstoned). The golden
 * comparison runs every batch twice: once as shipped, once with the
 * prefilter's read answering nothing, which is the pre-v1.42 path where every
 * row went through the reconciler. Statuses, reasons and counters must match
 * exactly; only the transaction count may differ.
 *
 * v1.44 — the golden run is also blind to the set-based insert: its
 * `INSERT … ON CONFLICT DO NOTHING` stand-in lands nothing, so every row
 * reaches the reconciler one at a time, the sequential path. The shipped run
 * takes the set insert, and the two must still leave the same table.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

interface StoredRow {
  id: string;
  userId: string;
  type: string;
  source: string;
  externalId: string | null;
  measuredAt: Date;
  sleepStage: string | null;
  value: number;
  deletedAt: Date | null;
}

const store = vi.hoisted(() => ({
  rows: [] as StoredRow[],
  /** Golden mode: the prefilter's read answers nothing. */
  prefilterBlind: false,
  /** Golden mode: the set-based insert lands nothing. */
  setInsertBlind: false,
  nextId: 1,
}));

function sameInstant(a: Date, b: Date) {
  return a.getTime() === b.getTime();
}

vi.mock("@/lib/db", () => {
  const prisma = {
    user: {
      update: vi.fn().mockResolvedValue({}),
      findUnique: vi.fn().mockResolvedValue({ timezone: "Europe/Berlin" }),
    },
    measurement: {
      findMany: vi.fn(
        async (args: {
          where: {
            userId: string;
            OR?: unknown;
            deletedAt?: null;
            type?: { in: string[] };
            source?: string;
            externalId?: { in: string[] };
          };
        }) => {
          const where = args.where;
          // Cross-source merge probe: these suites post no MANUAL twins.
          if (where.OR) return [];
          const ids = where.externalId?.in ?? [];
          // The `folded_window` lookup: live `stats:` rows by id.
          if (where.deletedAt === null) {
            return store.rows.filter(
              (r) =>
                r.userId === where.userId &&
                r.deletedAt === null &&
                r.source === where.source &&
                (where.type?.in ?? []).includes(r.type) &&
                r.externalId !== null &&
                ids.includes(r.externalId),
            );
          }
          // The prefilter: every row, live or not, carrying a posted id.
          if (store.prefilterBlind) return [];
          return store.rows.filter(
            (r) =>
              r.userId === where.userId &&
              r.externalId !== null &&
              ids.includes(r.externalId),
          );
        },
      ),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) =>
      fn({
        measurement: {
          // `INSERT … ON CONFLICT DO NOTHING` over both unique identities,
          // in VALUES order, returning the rows that landed.
          createManyAndReturn: async (args: {
            data: Array<{
              userId: string;
              type: string;
              source: string;
              externalId: string;
              measuredAt: Date;
              sleepStage: string | null;
              value: number;
            }>;
          }) => {
            if (store.setInsertBlind) return [];
            const landed: Array<{
              type: string;
              source: string;
              externalId: string;
            }> = [];
            for (const d of args.data) {
              const scope = store.rows.filter(
                (r) =>
                  r.userId === d.userId &&
                  r.type === d.type &&
                  r.source === d.source,
              );
              const conflict = scope.some(
                (r) =>
                  r.externalId === d.externalId ||
                  (sameInstant(r.measuredAt, d.measuredAt) &&
                    r.sleepStage === (d.sleepStage ?? null)),
              );
              if (conflict) continue;
              store.rows.push({
                id: `m${store.nextId++}`,
                userId: d.userId,
                type: d.type,
                source: d.source,
                externalId: d.externalId,
                measuredAt: d.measuredAt,
                sleepStage: d.sleepStage ?? null,
                value: d.value,
                deletedAt: null,
              });
              landed.push({
                type: d.type,
                source: d.source,
                externalId: d.externalId,
              });
            }
            return landed;
          },
        },
      }),
    ),
  };
  return { prisma };
});

vi.mock("@/lib/export/restore-lock", () => ({
  lockMeasurementUser: async () => undefined,
}));

vi.mock("@/lib/measurements/reconcile-external-measurement", async () =>
  (await import("./reconcile-mock")).withSetReconciler({
    reconcileExternalMeasurement: async (
      _tx: unknown,
      desired: {
        userId: string;
        type: string;
        source: string;
        externalId: string;
        measuredAt: Date;
        sleepStage?: string | null;
        value: number;
      },
      options: { exactExternalMatch?: "update" | "duplicate" } = {},
    ) => {
      const scope = store.rows.filter(
        (r) =>
          r.userId === desired.userId &&
          r.type === desired.type &&
          r.source === desired.source,
      );
      const externalHit = scope.find(
        (r) => r.externalId === desired.externalId,
      );
      const naturalHit = scope.find(
        (r) =>
          sameInstant(r.measuredAt, desired.measuredAt) &&
          r.sleepStage === (desired.sleepStage ?? null),
      );
      if (!externalHit && !naturalHit) {
        const row: StoredRow = {
          id: `m${store.nextId++}`,
          userId: desired.userId,
          type: desired.type,
          source: desired.source,
          externalId: desired.externalId,
          measuredAt: desired.measuredAt,
          sleepStage: desired.sleepStage ?? null,
          value: desired.value,
          deletedAt: null,
        };
        store.rows.push(row);
        return { status: "inserted", row };
      }
      // The reconciler's rule: an immutable sample whose external identity
      // names a deleted row stays deleted (`tombstone-repost.ts`).
      if (
        options.exactExternalMatch === "duplicate" &&
        externalHit?.deletedAt
      ) {
        return { status: "duplicate", row: externalHit, tombstoned: true };
      }
      const canonical = (externalHit ?? naturalHit)!;
      const redundant =
        externalHit && naturalHit && externalHit !== naturalHit
          ? naturalHit
          : undefined;
      if (
        options.exactExternalMatch === "duplicate" &&
        externalHit === naturalHit
      ) {
        return { status: "duplicate", row: canonical };
      }
      if (redundant) {
        redundant.deletedAt = new Date();
        redundant.measuredAt = new Date(0);
      }
      const wasDeleted = canonical.deletedAt !== null;
      canonical.externalId = desired.externalId;
      canonical.measuredAt = desired.measuredAt;
      canonical.sleepStage = desired.sleepStage ?? null;
      canonical.value = desired.value;
      canonical.deletedAt = null;
      return {
        status: wasDeleted ? "resurrected" : "updated",
        row: canonical,
        dirtyIdentities: [],
      };
    },
  }),
);

vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/auth/audit", () => ({
  auditLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/logging/transports", () => ({ emitIfSampled: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: vi.fn() }));
vi.mock("@/lib/jobs/pr-detection", () => ({
  enqueuePrDetection: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/jobs/reminder-satisfy", () => ({
  enqueueReminderSatisfy: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/cache/invalidate", () => ({
  invalidateUserMeasurements: vi.fn(),
}));
vi.mock("@/lib/rollups/after-measurement-mutation", () => ({
  afterMeasurementMutation: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/arrivals/emit-shared", () => ({
  emitDataArrival: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/daily/morning-refresh-trigger", () => ({
  maybeEnqueueMorningRefresh: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({ get: () => null })),
  cookies: vi.fn(async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  })),
}));

import { POST } from "../route";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth/session";
import { auditLog } from "@/lib/auth/audit";
import { checkRateLimit } from "@/lib/rate-limit";
import { enqueuePrDetection } from "@/lib/jobs/pr-detection";
import { enqueueReminderSatisfy } from "@/lib/jobs/reminder-satisfy";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";

const USER = "user-1";
const NOW = Date.now();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Entry {
  hkIdentifier: string;
  value: number;
  unit: string;
  startDate: string;
  endDate: string;
  externalId: string;
  sleepStage?: number;
  source?: "APPLE_HEALTH" | "MANUAL";
}

function weight(externalId: string, at: Date, value = 80): Entry {
  return {
    hkIdentifier: "HKQuantityTypeIdentifierBodyMass",
    value,
    unit: "kg",
    startDate: at.toISOString(),
    endDate: at.toISOString(),
    externalId,
  };
}

function pulse(externalId: string, at: Date, value = 60): Entry {
  return {
    hkIdentifier: "HKQuantityTypeIdentifierHeartRate",
    value,
    unit: "count/min",
    startDate: at.toISOString(),
    endDate: at.toISOString(),
    externalId,
  };
}

function seed(row: Partial<StoredRow> & { externalId: string; type: string }) {
  store.rows.push({
    id: `seed${store.nextId++}`,
    userId: USER,
    source: "APPLE_HEALTH",
    measuredAt: new Date(NOW - DAY),
    sleepStage: null,
    value: 80,
    deletedAt: null,
    ...row,
  });
}

function request(entries: Entry[], syncTrigger?: string) {
  return new NextRequest("http://localhost/api/measurements/batch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ entries, ...(syncTrigger ? { syncTrigger } : {}) }),
  });
}

type Body = {
  data: {
    processed: number;
    inserted: number;
    updated: number;
    duplicates: number;
    failed: number;
    entries: Array<{ index: number; status: string; reason?: string }>;
  };
};

async function post(entries: Entry[], syncTrigger?: string) {
  const res = await POST(request(entries, syncTrigger));
  expect(res.status).toBe(200);
  return ((await res.json()) as Body).data;
}

/** Run a batch on a copy of the store as shipped and on a copy without the prefilter. */
async function golden(setup: () => void, entries: Entry[]) {
  store.rows = [];
  store.nextId = 1;
  setup();
  store.prefilterBlind = true;
  store.setInsertBlind = true;
  vi.mocked(prisma.$transaction).mockClear();
  const old = await post(entries);
  const oldTransactions = vi.mocked(prisma.$transaction).mock.calls.length;
  const oldRows = JSON.stringify(store.rows);

  store.rows = [];
  store.nextId = 1;
  setup();
  store.prefilterBlind = false;
  store.setInsertBlind = false;
  vi.mocked(prisma.$transaction).mockClear();
  const next = await post(entries);
  const transactions = vi.mocked(prisma.$transaction).mock.calls.length;
  expect(next).toEqual(old);
  expect(JSON.stringify(store.rows)).toBe(oldRows);
  return { old, next, oldTransactions, transactions };
}

beforeEach(() => {
  vi.clearAllMocks();
  store.rows = [];
  store.prefilterBlind = false;
  store.setInsertBlind = false;
  vi.mocked(getSession).mockResolvedValue({
    session: { id: "s", expiresAt: new Date(NOW + HOUR) },
    user: { id: USER, username: "u", role: "USER" as const },
  } as never);
  vi.mocked(checkRateLimit).mockResolvedValue({
    allowed: true,
    limit: 60,
    remaining: 60,
    resetAt: NOW + 60_000,
  });
});

describe("exact-duplicate prefilter (v1.42)", () => {
  it("1: 500 exact live duplicates open no transaction and answer as before", async () => {
    const entries = Array.from({ length: 500 }, (_, i) =>
      weight(`uuid-${i}`, new Date(NOW - DAY - i * 60_000)),
    );
    const setup = () =>
      entries.forEach((e) =>
        seed({
          type: "WEIGHT",
          externalId: e.externalId,
          measuredAt: new Date(e.endDate),
        }),
      );
    const { next, oldTransactions, transactions } = await golden(
      setup,
      entries,
    );
    expect(next.duplicates).toBe(500);
    // Without the prefilter: two set-insert statements that land nothing,
    // then the reconciler in chunks of 200.
    expect(oldTransactions).toBe(5);
    expect(transactions).toBe(0);
  });

  it("2: an exact hit on a tombstone stays a duplicate and the row stays deleted", async () => {
    const at = new Date(NOW - DAY);
    const setup = () =>
      seed({
        type: "WEIGHT",
        externalId: "uuid-gone",
        measuredAt: at,
        deletedAt: new Date(NOW - HOUR),
      });
    const { next, transactions } = await golden(setup, [
      weight("uuid-gone", at),
    ]);
    expect(next.entries[0]).toEqual({
      index: 0,
      status: "skipped",
      reason: "deleted_in_healthlog",
    });
    expect(transactions).toBe(0);
    expect(store.rows[0].deletedAt).not.toBeNull();
  });

  it("3: the same id at another instant still reconciles to `updated`", async () => {
    const setup = () =>
      seed({
        type: "WEIGHT",
        externalId: "uuid-move",
        measuredAt: new Date(NOW - 2 * DAY),
      });
    const { next, transactions } = await golden(setup, [
      weight("uuid-move", new Date(NOW - DAY)),
    ]);
    expect(next.entries[0].status).toBe("updated");
    // The store holds its external identity, so it skips the set insert and
    // the reconciler moves it.
    expect(transactions).toBe(1);
  });

  it("4: the same id with another sleep stage still reconciles", async () => {
    const at = new Date(NOW - DAY);
    const setup = () =>
      seed({
        type: "SLEEP_DURATION",
        externalId: "uuid-sleep",
        measuredAt: at,
        sleepStage: "DEEP",
        value: 30,
      });
    const entry: Entry = {
      hkIdentifier: "HKCategoryTypeIdentifierSleepAnalysis",
      value: 30,
      unit: "min",
      startDate: new Date(at.getTime() - 30 * 60_000).toISOString(),
      endDate: at.toISOString(),
      externalId: "uuid-sleep",
      sleepStage: 3,
    };
    const { transactions } = await golden(setup, [entry]);
    expect(transactions).toBe(1);
  });

  it("5: `stats:` rows are never prefiltered; a second snapshot is superseded", async () => {
    const day = new Date(NOW - DAY).toISOString().slice(0, 10);
    const id = `stats:HKQuantityTypeIdentifierStepCount:${day}`;
    const steps = (value: number): Entry => ({
      hkIdentifier: "HKQuantityTypeIdentifierStepCount",
      value,
      unit: "count",
      startDate: `${day}T00:00:00.000Z`,
      endDate: `${day}T18:00:00.000Z`,
      externalId: id,
    });
    const setup = () =>
      seed({
        type: "ACTIVITY_STEPS",
        externalId: id,
        measuredAt: new Date(`${day}T18:00:00.000Z`),
        value: 1000,
      });
    const { next, transactions } = await golden(setup, [
      steps(2000),
      steps(3000),
    ]);
    expect(next.entries).toEqual([
      { index: 0, status: "duplicate", reason: "superseded_in_batch" },
      { index: 1, status: "updated" },
    ]);
    expect(transactions).toBe(1);
  });

  it("6: an id twice in the batch and not stored inserts once, then duplicates", async () => {
    const at = new Date(NOW - DAY);
    const { next } = await golden(() => {}, [
      weight("uuid-twice", at),
      weight("uuid-twice", at),
    ]);
    expect(next.entries.map((e) => e.status)).toEqual([
      "inserted",
      "duplicate",
    ]);
  });

  it("6b: a stored id posted twice is left to the reconciler", async () => {
    const at = new Date(NOW - DAY);
    const setup = () =>
      seed({ type: "WEIGHT", externalId: "uuid-twice", measuredAt: at });
    const { transactions } = await golden(setup, [
      weight("uuid-twice", at),
      weight("uuid-twice", at),
    ]);
    // Both in one reconciler chunk, one after the other.
    expect(transactions).toBe(1);
  });

  it("9: the same id held by another account is not a duplicate", async () => {
    const at = new Date(NOW - DAY);
    const setup = () =>
      seed({
        type: "WEIGHT",
        externalId: "uuid-shared",
        measuredAt: at,
        userId: "user-2",
      });
    const { next } = await golden(setup, [weight("uuid-shared", at)]);
    expect(next.entries[0].status).toBe("inserted");
  });

  it("10: an all-duplicate batch still sets the sync checkpoint", async () => {
    const at = new Date(NOW - DAY);
    seed({ type: "WEIGHT", externalId: "uuid-dup", measuredAt: at });
    await post([weight("uuid-dup", at)], "background");
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: USER },
      data: {
        lastSyncedAt: expect.any(Date),
        healthKitLastSyncedAt: expect.any(Date),
        healthKitLastSyncTrigger: "background",
        healthKitLastBackgroundSyncAt: expect.any(Date),
      },
    });
  });
});

describe("a batch of duplicates only (v1.42)", () => {
  it("enqueues no PR detection, no reminder sweep and writes no detection audit row", async () => {
    const at = new Date(NOW - DAY);
    seed({ type: "WEIGHT", externalId: "uuid-dup", measuredAt: at });
    await post([weight("uuid-dup", at)]);
    expect(enqueuePrDetection).not.toHaveBeenCalled();
    expect(enqueueReminderSatisfy).not.toHaveBeenCalled();
    expect(
      vi
        .mocked(auditLog)
        .mock.calls.some(
          ([action]) => action === "personal_records.detection_enqueued",
        ),
    ).toBe(false);
  });

  it("still enqueues all three when a row was written", async () => {
    await post([weight("uuid-new", new Date(NOW - DAY))]);
    expect(enqueuePrDetection).toHaveBeenCalledTimes(1);
    expect(enqueueReminderSatisfy).toHaveBeenCalledTimes(1);
    // The enqueue is telemetry on the wide event, never an audit row.
    expect(
      vi
        .mocked(auditLog)
        .mock.calls.some(
          ([action]) => action === "personal_records.detection_enqueued",
        ),
    ).toBe(false);
  });
});

describe("cache invalidation, whatever the origin", () => {
  // A background sync deletes like a foreground one: the first read after
  // it must not be the pre-sync body. Every call says how far back the
  // batch reached (`touchedFrom`) and which types it wrote (`types`), so
  // closed blocks of older readings and cells of other types stay.
  it.each(["foreground", "manual", "background", "push", undefined])(
    "syncTrigger %s",
    async (trigger) => {
      const at = new Date(NOW - DAY);
      await post([weight(`uuid-${trigger}`, at)], trigger);
      expect(invalidateUserMeasurements).toHaveBeenCalledWith(USER, {
        touchedFrom: at,
        types: ["WEIGHT"],
      });
    },
  );

  it("does the same for a background batch that wrote a hand-entered reading", async () => {
    await post(
      [
        {
          ...weight("manual-1", new Date(NOW - DAY)),
          source: "MANUAL",
        },
      ],
      "background",
    );
    expect(invalidateUserMeasurements).toHaveBeenCalledWith(USER, {
      touchedFrom: new Date(NOW - DAY),
      types: ["WEIGHT"],
    });
  });
});

describe("folded_window guard (v1.42)", () => {
  // Europe/Berlin is UTC+1 in winter and UTC+2 in summer; the store's
  // account zone is Berlin. 120 days back is past the 90-day dense window.
  const old = new Date(NOW - 120 * DAY);
  const localHourId = () => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Berlin",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hour12: false,
    }).formatToParts(old);
    const get = (t: string) => parts.find((p) => p.type === t)!.value;
    const hour = get("hour") === "24" ? "00" : get("hour");
    return `stats:HKQuantityTypeIdentifierHeartRate:${get("year")}-${get("month")}-${get("day")}T${hour}`;
  };

  it("12a: an old raw sample under a live hourly `stats:` row is a folded duplicate", async () => {
    seed({
      type: "PULSE",
      externalId: localHourId(),
      measuredAt: new Date(old.getTime() + 1),
    });
    const data = await post([pulse("uuid-old-hr", old)]);
    expect(data.entries[0]).toEqual({
      index: 0,
      status: "duplicate",
      reason: "folded_window",
    });
    expect(store.rows.some((r) => r.externalId === "uuid-old-hr")).toBe(false);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("12b: without a covering `stats:` row it is inserted", async () => {
    const data = await post([pulse("uuid-old-hr", old)]);
    expect(data.entries[0].status).toBe("inserted");
  });

  it("12b': a tombstoned `stats:` row does not cover", async () => {
    seed({
      type: "PULSE",
      externalId: localHourId(),
      measuredAt: new Date(old.getTime() + 1),
      deletedAt: new Date(),
    });
    const data = await post([pulse("uuid-old-hr", old)]);
    expect(data.entries[0].status).toBe("inserted");
  });

  it("12c: a mean-type sample younger than 36 h is inserted even under a daily row", async () => {
    const recent = new Date(NOW - 2 * HOUR);
    const day = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Berlin",
    }).format(recent);
    seed({
      type: "RESPIRATORY_RATE",
      externalId: `stats:HKQuantityTypeIdentifierRespiratoryRate:${day}`,
      measuredAt: new Date(recent.getTime() + 1),
    });
    const data = await post([
      {
        hkIdentifier: "HKQuantityTypeIdentifierRespiratoryRate",
        value: 14,
        unit: "count/min",
        startDate: recent.toISOString(),
        endDate: recent.toISOString(),
        externalId: "uuid-rr",
      },
    ]);
    expect(data.entries[0].status).toBe("inserted");
  });

  it("does not touch a MANUAL reading of the same instant", async () => {
    seed({
      type: "PULSE",
      externalId: localHourId(),
      measuredAt: new Date(old.getTime() + 1),
    });
    const data = await post([{ ...pulse("manual-hr", old), source: "MANUAL" }]);
    expect(data.entries[0].status).toBe("inserted");
  });
});

describe("set-based insert (v1.44)", () => {
  it("500 fresh samples land in two statements, as the reconciler would have", async () => {
    const entries = Array.from({ length: 500 }, (_, i) =>
      pulse(`fresh-${i}`, new Date(NOW - DAY - i * 60_000), 60 + (i % 30)),
    );
    const { next, oldTransactions, transactions } = await golden(
      () => undefined,
      entries,
    );
    expect(next.inserted).toBe(500);
    expect(oldTransactions).toBe(5);
    expect(transactions).toBe(2);
  });

  it("a mix of fresh, moved and tombstoned rows leaves the same table", async () => {
    const at = (h: number) => new Date(NOW - DAY - h * HOUR);
    const setup = () => {
      // Moves: the stored row sits at another instant.
      seed({ type: "WEIGHT", externalId: "moved", measuredAt: at(9) });
      // A tombstone at a different instant under the same id: the sample
      // stays deleted (`tombstone-repost.ts`), it is not resurrected.
      seed({
        type: "WEIGHT",
        externalId: "back",
        measuredAt: at(8),
        deletedAt: new Date(NOW - HOUR),
      });
      // Natural-identity collision under another id: reconciled, not inserted.
      seed({ type: "WEIGHT", externalId: "other", measuredAt: at(3) });
    };
    const { next, transactions } = await golden(setup, [
      weight("fresh-a", at(1)),
      weight("moved", at(2)),
      weight("collides", at(3)),
      weight("fresh-b", at(4)),
      weight("back", at(5)),
      weight("fresh-c", at(6)),
    ]);
    expect(next.entries.map((e) => e.status)).toEqual([
      "inserted",
      "updated",
      "updated",
      "inserted",
      "skipped",
      "inserted",
    ]);
    expect(next.entries[4]).toMatchObject({ reason: "deleted_in_healthlog" });
    // One set statement, then the three rows it skipped in one chunk.
    expect(transactions).toBe(2);
  });

  it("a row sharing an identity in the batch flushes the buffer first", async () => {
    const at = new Date(NOW - DAY);
    const { next } = await golden(
      () => undefined,
      [
        weight("solo", new Date(at.getTime() - HOUR)),
        weight("twice", at),
        weight("twice", at),
      ],
    );
    expect(next.entries.map((e) => e.status)).toEqual([
      "inserted",
      "inserted",
      "duplicate",
    ]);
  });

  it("keeps the order when a later reconcile would claim a buffered row's slot", async () => {
    // Stored X at t1. C moves X to t5; D and E share t1, so neither is
    // buffered. Sequentially C frees t1 before D arrives: D inserts, E
    // merges into D. Reconciling D before C would instead take X's row for
    // D and leave C to insert, a different table with the same rows.
    const t1 = new Date(NOW - DAY - HOUR);
    const t5 = new Date(NOW - DAY - 5 * HOUR);
    const { next } = await golden(
      () => seed({ type: "WEIGHT", externalId: "X", measuredAt: t1 }),
      [weight("X", t5), weight("Y", t1), weight("Z", t1)],
    );
    expect(next.entries.map((e) => e.status)).toEqual([
      "updated",
      "inserted",
      "updated",
    ]);
  });
});
