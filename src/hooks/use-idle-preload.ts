import { useEffect } from "react";

/**
 * Fetch the chunk behind `load` once the page has settled: a surface the shell
 * opens on a tap stays off the first load and is there when the tap comes. A
 * failed fetch is left to the open itself, which asks again and reports it.
 *
 * `load` must be a stable, module-level function.
 */
export function useIdlePreload(load: () => Promise<unknown>): void {
  useEffect(() => {
    const run = () => void load().catch(() => undefined);
    // Safari has no `requestIdleCallback`.
    if (typeof window.requestIdleCallback !== "function") {
      const timer = window.setTimeout(run, 1500);
      return () => window.clearTimeout(timer);
    }
    const id = window.requestIdleCallback(run, { timeout: 5000 });
    return () => window.cancelIdleCallback(id);
  }, [load]);
}
