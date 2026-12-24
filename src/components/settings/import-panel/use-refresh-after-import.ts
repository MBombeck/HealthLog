import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { invalidateAfterBulkWrite } from "@/lib/query-keys";

/**
 * Refresh the record's reads once an import job ends. The job writes behind
 * the session's back, so the pages visited before it kept their old answer.
 *
 * `job` is `undefined` while the status is still loading. The status also
 * answers with the last job of an earlier visit: a job that had already ended
 * when the card first heard of it changed nothing since. A failed job counts,
 * it may have written part of the file.
 */
export function useRefreshAfterImport(
  job: { id: string; ended: boolean } | null | undefined,
): void {
  const queryClient = useQueryClient();
  const handled = useRef<string | null | undefined>(undefined);
  const id = job?.id ?? null;
  const ended = job?.ended ?? false;
  const loading = job === undefined;
  useEffect(() => {
    if (loading) return;
    const first = handled.current === undefined;
    if (!ended) {
      if (first) handled.current = null;
      return;
    }
    if (handled.current === id) return;
    handled.current = id;
    if (!first) void invalidateAfterBulkWrite(queryClient);
  }, [loading, id, ended, queryClient]);
}
