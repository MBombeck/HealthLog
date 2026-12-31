import { useEffect, type RefObject } from "react";

/**
 * A refusal that appears in a sheet has to be seen: in a long form it mounts
 * below the pinned footer, and the press on Save looks as if nothing happened.
 * So an alert that shows up after the reader did something in the sheet, and
 * lies outside the visible part of the body, is scrolled into it. One that is
 * there when the sheet opens moves nothing.
 */
export function useRevealAlert(
  bodyRef: RefObject<HTMLElement | null>,
  open: boolean,
): void {
  useEffect(() => {
    if (!open) return;
    let observer: MutationObserver | null = null;
    const act = () => {
      const body = bodyRef.current;
      if (observer || !body) return;
      observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            const alert = alertIn(node);
            if (alert) reveal(alert, body);
          }
        }
      });
      observer.observe(body, { childList: true, subtree: true });
    };
    document.addEventListener("pointerdown", act, true);
    document.addEventListener("keydown", act, true);
    return () => {
      observer?.disconnect();
      document.removeEventListener("pointerdown", act, true);
      document.removeEventListener("keydown", act, true);
    };
  }, [bodyRef, open]);
}

function alertIn(node: Node): Element | null {
  if (!(node instanceof Element)) return null;
  return node.matches('[role="alert"]')
    ? node
    : node.querySelector('[role="alert"]');
}

function reveal(alert: Element, body: HTMLElement): void {
  const seen = body.getBoundingClientRect();
  const at = alert.getBoundingClientRect();
  if (at.top >= seen.top && at.bottom <= seen.bottom) return;
  alert.scrollIntoView({ block: "center" });
}
