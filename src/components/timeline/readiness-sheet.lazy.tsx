"use client";

/**
 * The readiness sheet, loaded when it first opens (v1.42, #613), so neither
 * Settings nor the timeline carries its code until then. Client-only: the
 * sheet is closed on the server.
 */
import dynamic from "next/dynamic";

import { openOnDemand } from "@/components/ui/open-on-demand";

export const TimelineReadinessSheet = openOnDemand(
  dynamic(
    () => import("./readiness-sheet").then((m) => m.TimelineReadinessSheet),
    { ssr: false },
  ),
);
