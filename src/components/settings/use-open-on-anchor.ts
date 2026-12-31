import { useEffect } from "react";

/** Open a sheet when the page is reached through its row's own anchor. */
export function useOpenOnAnchor(anchor: string, open: () => void): void {
  useEffect(() => {
    if (window.location.hash === `#${anchor}`) open();
    // Once, on arrival; a later hash change is the reader's own scrolling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor]);
}
