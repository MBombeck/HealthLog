import { useEffect, useRef } from "react";

import { onAnchorFollowed } from "@/lib/dom/scroll-to-anchor";

/**
 * Open a sheet when its row's own anchor is followed: on arrival, and from the
 * search while the page is already open.
 */
export function useOpenOnAnchor(anchor: string, open: () => void): void {
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => {
    if (window.location.hash === `#${anchor}`) latest.current();
    return onAnchorFollowed((followed) => {
      if (followed === anchor) latest.current();
    });
  }, [anchor]);
}
