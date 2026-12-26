/**
 * The one `popstate` listener that may stop a Back press before the router
 * sees it. Browsers call the listeners on `window` in the order they were
 * added, capture or not, and the router adds its own while it hydrates: a
 * guard a form adds later is called after the page is gone. So
 * `instrumentation-client.ts` installs this listener before hydration, and a
 * form registers its guard here.
 *
 * A page can hold several guards (two lists in one editor page), and one
 * question answers for all of them: the first guard that stops the event
 * asks alone, and once the person confirmed there, that guard returns `true`
 * for the step it then takes and no other guard is asked about it.
 */
type PopStateGuard = (event: PopStateEvent) => boolean | void;

const guards = new Set<PopStateGuard>();

export function installPopStateGuards(): void {
  window.addEventListener("popstate", (event) => {
    for (const guard of guards) {
      const confirmed = guard(event);
      // A guard that stopped the event, or takes the step it was allowed,
      // answers for it alone.
      if (confirmed || event.cancelBubble) return;
    }
  });
}

/** Registers a guard; returns its removal. */
export function guardPopState(guard: PopStateGuard): () => void {
  guards.add(guard);
  return () => guards.delete(guard);
}
