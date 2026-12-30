"use client";

import dynamic from "next/dynamic";

import { openOnDemand } from "@/components/ui/open-on-demand";

/** The two illness forms, which load with their first open. */
export const LogDaySheet = openOnDemand(
  dynamic(() => import("./log-day-sheet").then((m) => m.LogDaySheet), {
    ssr: false,
  }),
);

export const NewEpisodeSheet = openOnDemand(
  dynamic(() => import("./new-episode-sheet").then((m) => m.NewEpisodeSheet), {
    ssr: false,
  }),
);
