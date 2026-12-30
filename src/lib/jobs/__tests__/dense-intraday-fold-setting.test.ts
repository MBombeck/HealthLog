/**
 * 1.51 — the fold job reads the operator setting.
 *
 * Pins the three promises made for the setting: the job folds at the window
 * the operator chose (90, 180 or 365 days) and not at all when it is off;
 * `DENSE_INTRADAY_RETENTION_ENABLED=false` keeps the fold off whatever is
 * stored; and an install that never chose (no row, or the column defaults)
 * folds after 90 days as before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { settingsFindUnique, runDenseIntradayRetention } = vi.hoisted(() => ({
  settingsFindUnique: vi.fn(),
  runDenseIntradayRetention: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    appSettings: {
      findUnique: (...args: unknown[]) => settingsFindUnique(...args),
    },
  },
}));
vi.mock(
  "@/lib/measurements/dense-intraday-retention",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/measurements/dense-intraday-retention")
    >()),
    runDenseIntradayRetention,
  }),
);
vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));

import { runDenseIntradayRetentionForUser } from "@/lib/jobs/dense-intraday-retention";
import {
  DENSE_INTRADAY_FOLD_DEFAULT,
  RAW_SAMPLES_KEPT_FOREVER_DAYS,
  rawSampleWindowDays,
  resolveDenseIntradayFold,
} from "@/lib/measurements/dense-intraday-fold-setting";

const SUMMARY = {
  stoppedEarly: false,
  totals: {
    usersScanned: 1,
    daysConsolidated: 1,
    perSampleRowsSoftDeleted: 1,
    hourlyRowsUpserted: 1,
    dailyRowsRetired: 0,
    derivedRestingRowsUpserted: 0,
    syncResetsStamped: 0,
    hoursLeftAsStored: 0,
    daysFailed: 0,
  },
};

function stored(enabled: boolean, days: number) {
  settingsFindUnique.mockResolvedValue({
    denseIntradayFoldEnabled: enabled,
    denseIntradayFoldDays: days,
  });
}

beforeEach(() => {
  settingsFindUnique.mockReset();
  runDenseIntradayRetention.mockReset();
  runDenseIntradayRetention.mockResolvedValue(SUMMARY);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the fold job honours the operator's window", () => {
  it.each([90, 180, 365])("folds after %i days", async (days) => {
    stored(true, days);
    await runDenseIntradayRetentionForUser("u1");
    expect(runDenseIntradayRetention).toHaveBeenCalledTimes(1);
    expect(runDenseIntradayRetention.mock.calls[0][1]).toMatchObject({
      userId: "u1",
      retentionDays: days,
    });
  });

  it("folds nothing when the operator keeps every sample", async () => {
    stored(false, 180);
    const result = await runDenseIntradayRetentionForUser("u1");
    expect(runDenseIntradayRetention).not.toHaveBeenCalled();
    expect(result.daysConsolidated).toBe(0);
  });
});

describe("the environment switch wins", () => {
  it("keeps the fold off whatever is stored", async () => {
    vi.stubEnv("DENSE_INTRADAY_RETENTION_ENABLED", "false");
    stored(true, 90);
    await runDenseIntradayRetentionForUser("u1");
    expect(runDenseIntradayRetention).not.toHaveBeenCalled();
  });

  it("reports the lock beside the stored choice", () => {
    expect(
      resolveDenseIntradayFold(
        { enabled: true, days: 180 },
        { DENSE_INTRADAY_RETENTION_ENABLED: "false" },
      ),
    ).toEqual({ enabled: true, days: 180, lockedByEnv: true, active: false });
  });

  const locked = (value: string | undefined) =>
    resolveDenseIntradayFold(null, { DENSE_INTRADAY_RETENTION_ENABLED: value })
      .lockedByEnv;

  it("is a lock for every way to write no", () => {
    for (const no of ["false", "False", "FALSE", "0", "no", "off", " off "]) {
      expect(locked(no), no).toBe(true);
    }
  });

  it("is a lock for a value it cannot read: a fold cannot be undone", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(locked("flase")).toBe(true);
    vi.restoreAllMocks();
  });

  it("is no lock when unset, blank or on", () => {
    for (const yes of [undefined, "", "true", "1"]) {
      expect(locked(yes), String(yes)).toBe(false);
    }
  });
});

describe("an install that never chose", () => {
  it("folds after 90 days without a settings row", async () => {
    settingsFindUnique.mockResolvedValue(null);
    await runDenseIntradayRetentionForUser("u1");
    expect(runDenseIntradayRetention.mock.calls[0][1]).toMatchObject({
      retentionDays: 90,
    });
  });

  it("defaults to on and 90 days", () => {
    expect(DENSE_INTRADAY_FOLD_DEFAULT).toEqual({ enabled: true, days: 90 });
    expect(resolveDenseIntradayFold(null, {})).toEqual({
      enabled: true,
      days: 90,
      lockedByEnv: false,
      active: true,
    });
  });

  it("reads a window outside the choices as the default", () => {
    expect(resolveDenseIntradayFold({ enabled: true, days: 30 }, {}).days).toBe(
      90,
    );
  });
});

describe("the raw window readers and ingests split at", () => {
  it("is the chosen window while the fold runs, a century while it does not", () => {
    expect(
      rawSampleWindowDays(
        resolveDenseIntradayFold({ enabled: true, days: 365 }, {}),
      ),
    ).toBe(365);
    expect(
      rawSampleWindowDays(
        resolveDenseIntradayFold({ enabled: false, days: 90 }, {}),
      ),
    ).toBe(RAW_SAMPLES_KEPT_FOREVER_DAYS);
    expect(
      rawSampleWindowDays(
        resolveDenseIntradayFold(
          { enabled: true, days: 90 },
          { DENSE_INTRADAY_RETENTION_ENABLED: "false" },
        ),
      ),
    ).toBe(RAW_SAMPLES_KEPT_FOREVER_DAYS);
  });
});
