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
