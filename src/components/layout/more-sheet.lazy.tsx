"use client";

import { useState } from "react";

import { useIdlePreload } from "@/hooks/use-idle-preload";

import type { MoreSheetProps } from "./more-sheet";
import { onDemand, OnDemandPart } from "./on-demand";
import { SheetLoading } from "./sheet-loading";

export const moreSheetPart = onDemand<MoreSheetProps>(() =>
  import("./more-sheet").then((m) => m.MoreSheet),
);

/**
 * The "More" sheet for the tab bar. Its code, and the sheet primitive with it,
 * loads once the page is idle, not with every page's first load.
 */
export function MoreSheet(props: MoreSheetProps) {
  useIdlePreload(moreSheetPart.load);
  // Mounted from the first open on, so the close animation still plays.
  const [wanted, setWanted] = useState(false);
  if (props.open && !wanted) setWanted(true);
  if (!wanted) return null;
  const close = () => props.onOpenChange(false);
  return (
    <OnDemandPart
      part={moreSheetPart}
      props={props}
      wanted={props.open}
      loading={props.open ? <SheetLoading onCancel={close} /> : null}
      onFailed={close}
    />
  );
}
