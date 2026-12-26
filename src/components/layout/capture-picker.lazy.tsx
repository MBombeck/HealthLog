"use client";

import dynamic from "next/dynamic";
import { useState } from "react";

import { useIdlePreload } from "@/hooks/use-idle-preload";

import type { CapturePickerProps } from "./capture-picker";

const load = () => import("./capture-picker").then((m) => m.CapturePicker);
const Loaded = dynamic(load, { ssr: false });

/**
 * The capture picker for the app shell. Its code loads once the page is idle,
 * so a tap finds it ready and no page's first load carries it.
 */
export function CapturePicker(props: CapturePickerProps) {
  useIdlePreload(load);
  // Mounted from the first open on, so the close animation still plays.
  const [wanted, setWanted] = useState(false);
  if (props.open && !wanted) setWanted(true);
  return wanted ? <Loaded {...props} /> : null;
}
