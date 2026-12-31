import { envNumber } from "@/lib/env";

/** Longer than any record: a sweep with this window deletes nothing. */
export const RETENTION_KEEP_ALL_DAYS = 36_500;

/**
 * How many days a sweep keeps, from the environment. A window under `min` is
 * a slip and gives the default. A value that is no number of days ("5 years")
 * keeps everything: what a sweep deleted on a guess is gone. The log names it.
 */
export function retentionDays(
  name: string,
  { fallback, min }: { fallback: number; min: number },
): number {
  return envNumber(name, {
    fallback,
    min,
    max: RETENTION_KEEP_ALL_DAYS,
    unreadable: RETENTION_KEEP_ALL_DAYS,
    unit: "d",
  });
}
