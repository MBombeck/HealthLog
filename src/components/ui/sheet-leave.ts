"use client";

/**
 * A form sheet's way out to another page. `ResponsiveSheet` provides it; a
 * link inside the sheet (a linked record's chip) takes it, so following the
 * link asks the same unsaved-input question as Escape does, instead of
 * dropping the form without a word. Its own module, not the sheet's, so a
 * test that stands in for the sheet still renders the links.
 */
import * as React from "react";

/**
 * Leave the sheet for another page. `go` performs the navigation; it runs
 * after the sheet has closed, and only once the person agreed to lose what
 * they typed when the form holds unsaved input.
 */
export type SheetLeave = (go: () => void) => void;

export const SheetLeaveContext = React.createContext<SheetLeave | null>(null);

/**
 * The nearest form sheet's way out, or null outside one. A link inside a
 * sheet (a linked record's chip) goes through it, so following it asks the
 * same question as Escape instead of dropping the form without a word.
 */
export function useSheetLeave(): SheetLeave | null {
  return React.useContext(SheetLeaveContext);
}

/**
 * The click handler for a link inside a sheet. A plain click is held, the
 * sheet asks its question when the form holds unsaved input, and the link is
 * followed once the sheet has closed: the click is replayed on the same
 * anchor, so the router's own handling of the link stays in charge. A click
 * that opens a new tab or window is left alone; outside a sheet the handler
 * does nothing.
 */
export function useSheetLinkClick(): (
  event: React.MouseEvent<HTMLAnchorElement>,
) => void {
  const leave = useSheetLeave();
  const replaying = React.useRef(false);
  return (event) => {
    if (replaying.current) {
      replaying.current = false;
      return;
    }
    if (
      !leave ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    const anchor = event.currentTarget;
    leave(() => {
      replaying.current = true;
      anchor.click();
    });
  };
}
