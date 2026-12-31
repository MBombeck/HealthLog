/** What a person does when they take over: the scroll no longer pulls back. */
const TAKES_OVER = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

/** The element id a URL hash names, or "" for none (or a malformed one). */
export function anchorOf(hash: string): string {
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return "";
  }
}

/**
 * Scroll to the element with `id` once it exists, for a link that lands on a
 * card of a page that is still loading (a Settings section is its own lazy
 * chunk, and some cards wait for their reads).
 *
 * The shell resets the page's scroll on every route change, in an effect
 * that can run after the card has already appeared; the scroll therefore
 * waits two frames, and looks once more a moment later and scrolls again if
 * the card is no longer near the top. It gives up after `timeoutMs`, or as
 * soon as the person scrolls, taps or presses a key, and returns a cancel
 * function.
 *
 * With `pathname`, an element only counts once the URL is on that page, so a
 * same-named element on the page being left is never the one scrolled to.
 */
export function scrollToAnchorWhenReady(
  id: string,
  options: { pathname?: string; timeoutMs?: number } = {},
): () => void {
  const { pathname, timeoutMs = 5000 } = options;
  if (typeof document === "undefined" || id === "") return () => {};
  let done = false;
  const timers: number[] = [];
  let observer: MutationObserver | null = null;

  const finish = () => {
    done = true;
    observer?.disconnect();
    for (const timer of timers) window.clearTimeout(timer);
    for (const type of TAKES_OVER) {
      window.removeEventListener(type, finish, true);
    }
  };
  for (const type of TAKES_OVER) window.addEventListener(type, finish, true);

  const scroll = (el: HTMLElement) => {
    el.scrollIntoView({ block: "start" });
  };

  const land = (el: HTMLElement) => {
    observer?.disconnect();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (done) return;
        scroll(el);
        timers.push(
          window.setTimeout(() => {
            const target = document.getElementById(id);
            if (!done && target) {
              const top = target.getBoundingClientRect().top;
              if (top < 0 || top > window.innerHeight * 0.4) scroll(target);
            }
            finish();
          }, 300),
        );
      }),
    );
  };

  const look = () => {
    if (pathname !== undefined && window.location.pathname !== pathname) {
      return false;
    }
    const el = document.getElementById(id);
    if (el && el.getClientRects().length > 0) {
      land(el);
      return true;
    }
    return false;
  };

  if (!look()) {
    observer = new MutationObserver(() => {
      if (!done && look()) observer?.disconnect();
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "hidden", "style"],
    });
    timers.push(window.setTimeout(finish, timeoutMs));
  }
  return finish;
}

type AnchorListener = (id: string) => void;
const anchorListeners = new Set<AnchorListener>();

/**
 * Hear of an anchor followed on the page already open. The router changes the
 * URL through the history API, so the browser fires no `hashchange` for it.
 */
export function onAnchorFollowed(listener: AnchorListener): () => void {
  anchorListeners.add(listener);
  return () => {
    anchorListeners.delete(listener);
  };
}

/** Tell the page that the card `id` was asked for by name. */
export function announceAnchor(id: string): void {
  for (const listener of [...anchorListeners]) listener(id);
}
