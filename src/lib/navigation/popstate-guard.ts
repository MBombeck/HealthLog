/**
 * The one `popstate` listener that may stop a Back press before the router
 * sees it. Browsers call the listeners on `window` in the order they were
 * added, capture or not, and the router adds its own while it hydrates: a
 * guard a form adds later is called after the page is gone. So
 * `instrumentation-client.ts` installs this listener before hydration, and a
 * form registers its guard here.
 */
type PopStateGuard = (event: PopStateEvent) => void;

const guards = new Set<PopStateGuard>();

export function installPopStateGuards(): void {
  window.addEventListener("popstate", (event) => {
    for (const guard of guards) {
      guard(event);
      // A guard that stopped the event answers for it alone.
      if (event.cancelBubble) return;
    }
  });
}

/** Registers a guard; returns its removal. */
export function guardPopState(guard: PopStateGuard): () => void {
  guards.add(guard);
  return () => guards.delete(guard);
}
