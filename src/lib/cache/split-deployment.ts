/**
 * Whether this process shares the database with others that keep their own
 * cache: `HEALTHLOG_PROCESS_TYPE` set to anything but `all`. Read from the
 * environment directly, as `process-type.ts` does, so a test that stands in
 * for that module keeps every invalidation working.
 */
export function isSplitDeployment(): boolean {
  const raw = process.env.HEALTHLOG_PROCESS_TYPE?.trim().toLowerCase();
  return Boolean(raw) && raw !== "all";
}

/**
 * Whether this process answers requests. A split deployment's worker does
 * not, so a cell it warms in its own cache is never read; the readers'
 * processes lost the cell to the write's notice and rebuild it there.
 */
export function servesRequests(): boolean {
  return process.env.HEALTHLOG_PROCESS_TYPE?.trim().toLowerCase() !== "worker";
}
