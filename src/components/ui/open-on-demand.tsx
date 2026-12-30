"use client";

import { useState, type ComponentType } from "react";

/**
 * A sheet or dialog whose code loads the first time it opens, not with the
 * page. Wrap one that comes from `next/dynamic`: rendered closed, a dynamic
 * component still fetches its chunk. It stays mounted from then on, so
 * closing it keeps its animation.
 */
export function openOnDemand<P extends { open: boolean }>(
  Sheet: ComponentType<P>,
) {
  return function OpenOnDemand(props: P) {
    const [wanted, setWanted] = useState(props.open);
    if (props.open && !wanted) setWanted(true);
    return wanted ? <Sheet {...props} /> : null;
  };
}
