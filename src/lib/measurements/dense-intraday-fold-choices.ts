/**
 * 1.51 — the dense intraday fold setting's vocabulary, free of the database
 * client so the admin card and the setup step can import it in the browser.
 * The loader lives in `dense-intraday-fold-setting.ts`.
 */

/** The windows an operator can choose, in days. */
export const DENSE_INTRADAY_FOLD_DAY_CHOICES = [90, 180, 365] as const;

export type DenseIntradayFoldDays =
  (typeof DENSE_INTRADAY_FOLD_DAY_CHOICES)[number];

export interface DenseIntradayFoldPolicy {
  /** The operator's stored choice. */
  enabled: boolean;
  days: DenseIntradayFoldDays;
  /** `DENSE_INTRADAY_RETENTION_ENABLED=false` is set; the choice is moot. */
  lockedByEnv: boolean;
  /** Whether the fold runs: stored on and not locked off by the env. */
  active: boolean;
}

/**
 * The window a change starts folding, when it folds samples the current
 * choice keeps: switching the fold on, or shortening the window while it
 * runs. Null for a change that folds nothing new (a longer window, switching
 * it off, or any change while the environment locks the fold off). The fold
 * cannot be undone, so the controls ask before such a change.
 */
export function foldChangeLosesSamples(
  current: DenseIntradayFoldPolicy,
  change: { enabled?: boolean; days?: DenseIntradayFoldDays },
): DenseIntradayFoldDays | null {
  if (current.lockedByEnv) return null;
  const enabled = change.enabled ?? current.enabled;
  const days = change.days ?? current.days;
  if (!enabled) return null;
  if (!current.active || days < current.days) return days;
  return null;
}
