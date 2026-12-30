import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { invalidateAfterBulkWrite } from "@/lib/query-keys";

/**
 * The last import job of a status answer, and a refresh of the record's reads
 * once it ends. The job writes behind the session's back, so the pages visited
 * before it kept their old answer.
 *
 * `status` is `undefined` while it is still loading. It also answers with the
 * last job of an earlier visit: a job that had already ended when the card
 * first heard of it changed nothing since. A failed job counts, it may have
 * written part of the file.
 */
export function useImportJob<Job extends { jobId: string; status: string }>(
  status: { job: Job | null } | undefined,
  terminalStates: readonly string[],
): Job | null {
  const queryClient = useQueryClient();
  const handled = useRef<string | null | undefined>(undefined);
  const job = status?.job ?? null;
  const id = job?.jobId ?? null;
  const ended = job !== null && terminalStates.includes(job.status);
  const loading = status === undefined;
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
  return job;
}
