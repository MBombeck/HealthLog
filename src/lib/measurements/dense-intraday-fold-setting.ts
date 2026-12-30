/**
 * 1.51 — the dense intraday fold as an operator setting.
 *
 * The fold (`dense-intraday-retention.ts`) turns raw heart rate, SpO2 and HRV
 * samples into hourly means once they are older than a window. Until 1.51
 * the window was a constant of 90 days and the only switch was the
 * environment. Now the operator chooses on Admin › System status (or once
 * in the server setup): on or off, and 90, 180 or 365 days. An install that
 * existed before keeps on and 90 days, the column defaults.
 *
 * `DENSE_INTRADAY_RETENTION_ENABLED=false` still wins over the stored
 * choice: the fold stays off and the admin card shows the switch locked.
 *
 * Read afresh on every call (one singleton row): the fold runs in the worker
 * process while the admin writes in the web process, so no in-memory mirror
 * could be trusted across them.
 */
import { prisma } from "@/lib/db";
import {
  DENSE_INTRADAY_FOLD_DAY_CHOICES,
  type DenseIntradayFoldDays,
  type DenseIntradayFoldPolicy,
} from "@/lib/measurements/dense-intraday-fold-choices";
import { envFlag } from "@/lib/env";

/** The column defaults: what every install ran on before the setting. */
export const DENSE_INTRADAY_FOLD_DEFAULT = {
  enabled: true,
  days: 90 as DenseIntradayFoldDays,
} as const;

export function isDenseIntradayFoldDays(
  value: unknown,
): value is DenseIntradayFoldDays {
  return (DENSE_INTRADAY_FOLD_DAY_CHOICES as readonly unknown[]).includes(
    value,
  );
}

/**
 * Whether the environment switches the fold off, whatever is stored. The fold
 * cannot be undone, so a value that is neither yes nor no switches it off too.
 */
export function denseIntradayFoldLockedByEnv(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return !envFlag("DENSE_INTRADAY_RETENTION_ENABLED", {
    unset: true,
    unreadable: false,
    env,
  });
}

/**
 * The effective policy from the stored row (null before the singleton
 * exists) and the environment. Pure. A stored window outside the choices
 * (impossible under the CHECK) reads as the default.
 */
export function resolveDenseIntradayFold(
  stored: { enabled: boolean; days: number } | null,
  env: Record<string, string | undefined> = process.env,
): DenseIntradayFoldPolicy {
  const enabled = stored?.enabled ?? DENSE_INTRADAY_FOLD_DEFAULT.enabled;
  const days =
    stored && isDenseIntradayFoldDays(stored.days)
      ? stored.days
      : DENSE_INTRADAY_FOLD_DEFAULT.days;
  const lockedByEnv = denseIntradayFoldLockedByEnv(env);
  return { enabled, days, lockedByEnv, active: enabled && !lockedByEnv };
}

type SettingsClient = {
  appSettings: Pick<typeof prisma.appSettings, "findUnique">;
};

/** The effective policy, read from the `AppSettings` singleton. */
export async function loadDenseIntradayFold(
  client: SettingsClient = prisma,
): Promise<DenseIntradayFoldPolicy> {
  const row = await client.appSettings.findUnique({
    where: { id: "singleton" },
    select: { denseIntradayFoldEnabled: true, denseIntradayFoldDays: true },
  });
  return resolveDenseIntradayFold(
    row
      ? {
          enabled: row.denseIntradayFoldEnabled,
          days: row.denseIntradayFoldDays,
        }
      : null,
  );
}

/**
 * Stand-in for "no fold" where a window has to be a finite number of days
 * (an ingest split, a contract field): a century reaches past any record.
 */
export const RAW_SAMPLES_KEPT_FOREVER_DAYS = 36_500;

/**
 * How many days back raw samples stay: the window while the fold runs, a
 * century while it does not. Readers that skip a raw read past the window
 * and ingests that split raw from hourly at the fold's boundary use it, so
 * a longer window or no fold reaches them too.
 */
export function rawSampleWindowDays(policy: DenseIntradayFoldPolicy): number {
  return policy.active ? policy.days : RAW_SAMPLES_KEPT_FOREVER_DAYS;
}

/** {@link rawSampleWindowDays} of the stored policy, in milliseconds. */
export async function loadRawSampleWindowMs(
  client: SettingsClient = prisma,
): Promise<number> {
  return rawSampleWindowDays(await loadDenseIntradayFold(client)) * 86_400_000;
}
