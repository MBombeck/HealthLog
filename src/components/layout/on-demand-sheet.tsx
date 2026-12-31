"use client";

import { useState, type ComponentType } from "react";

import { onDemand, OnDemandPart } from "./on-demand";
import { SheetLoading } from "./sheet-loading";

/**
 * A sheet whose code loads with its first open. If the code does not arrive,
 * the page stays, a toast says so, `close` takes the open back, and the next
 * open asks again. Call it at module level.
 */
export function onDemandSheet<P extends { open: boolean }>(
  importer: () => Promise<ComponentType<P>>,
  close: (props: P) => void,
): ComponentType<P> {
  const part = onDemand(importer);
  return function OnDemandSheet(props: P) {
    // Mounted from the first open on, so the close animation still plays.
    const [wanted, setWanted] = useState(false);
    if (props.open && !wanted) setWanted(true);
    if (!wanted) return null;
    const takeBack = () => close(props);
    return (
      <OnDemandPart
        part={part}
        props={props}
        wanted={props.open}
        loading={props.open ? <SheetLoading onCancel={takeBack} /> : null}
        onFailed={takeBack}
      />
    );
  };
}
