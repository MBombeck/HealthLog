"use client";

import { useState } from "react";

import { useIdlePreload } from "@/hooks/use-idle-preload";

import type { CapturePickerProps } from "./capture-picker";
import { onDemand, OnDemandPart } from "./on-demand";
import { SheetLoading } from "./sheet-loading";

export const capturePickerPart = onDemand<CapturePickerProps>(() =>
  import("./capture-picker").then((m) => m.CapturePicker),
);

/**
 * The capture picker for the app shell. Its code loads once the page is idle,
 * so a tap finds it ready and no page's first load carries it.
 */
export function CapturePicker(props: CapturePickerProps) {
  useIdlePreload(capturePickerPart.load);
  // Mounted from the first open on, so the close animation still plays.
  const [wanted, setWanted] = useState(false);
  if (props.open && !wanted) setWanted(true);
  if (!wanted) return null;
  const close = () => props.onOpenChange(false);
  return (
    <OnDemandPart
      part={capturePickerPart}
      props={props}
      wanted={props.open}
      loading={props.open ? <SheetLoading onCancel={close} /> : null}
      onFailed={close}
    />
  );
}
