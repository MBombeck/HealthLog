"use client";

import dynamic from "next/dynamic";
import { useState } from "react";

import { useIdlePreload } from "@/hooks/use-idle-preload";

import type { MoreSheetProps } from "./more-sheet";

const load = () => import("./more-sheet").then((m) => m.MoreSheet);
const Loaded = dynamic(load, { ssr: false });

/**
 * The "More" sheet for the tab bar. Its code, and the sheet primitive with it,
 * loads once the page is idle, not with every page's first load.
 */
export function MoreSheet(props: MoreSheetProps) {
  useIdlePreload(load);
  // Mounted from the first open on, so the close animation still plays.
  const [wanted, setWanted] = useState(false);
  if (props.open && !wanted) setWanted(true);
  return wanted ? <Loaded {...props} /> : null;
}
