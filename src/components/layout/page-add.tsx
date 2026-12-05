"use client";

import { createContext, useContext, useEffect, useRef } from "react";

/**
 * How a view under a page's tabs answers the page's one "Add" button.
 *
 * A page that switches views with `Tabs` (Care: checkups, visits,
 * procedures, body sites) has one header, and the page renders it: title,
 * wrench and "Add" stand in the same place on every tab, whether or not the
 * tab's code has arrived. The create sheets stay with the views that own
 * them, so a view registers what "Add" opens here, by kind, and the page
 * calls it. A kind picked while its view is not mounted is held by the page
 * and runs when the view registers.
 *
 * Without a provider (a view rendered on its own) the hook does nothing.
 */
type Register = (kind: string, open: () => void) => () => void;

const PageAddContext = createContext<Register | null>(null);

export const PageAddProvider = PageAddContext.Provider;

export function usePageAdd(kind: string, open: () => void) {
  const register = useContext(PageAddContext);
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => register?.(kind, () => latest.current()), [register, kind]);
}
