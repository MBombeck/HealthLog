"use client";

import dynamic from "next/dynamic";

import { openOnDemand } from "@/components/ui/open-on-demand";

/** The timeline's own sheets, which load with their first open. */
export const LifeEventSheet = openOnDemand(
  dynamic(() => import("./life-event-sheet").then((m) => m.LifeEventSheet), {
    ssr: false,
  }),
);

export const RangeSheet = openOnDemand(
  dynamic(() => import("./range-sheet").then((m) => m.RangeSheet), {
    ssr: false,
  }),
);

export const CompareSheet = openOnDemand(
  dynamic(() => import("./compare-sheet").then((m) => m.CompareSheet), {
    ssr: false,
  }),
);
