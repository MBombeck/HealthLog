"use client";

import dynamic from "next/dynamic";

import { openOnDemand } from "@/components/ui/open-on-demand";

/** What the timeline shows only on request, loaded with its first use. */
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

export const CompareBar = dynamic(
  () => import("./compare-bar").then((m) => m.CompareBar),
  { ssr: false },
);
export const CompareShade = dynamic(
  () => import("./compare-overlay").then((m) => m.CompareShade),
  { ssr: false },
);
export const CompareLevels = dynamic(
  () => import("./compare-overlay").then((m) => m.CompareLevels),
  { ssr: false },
);

/** Asked for with the comparison's numbers, so it is there when they are. */
export function loadCompareView() {
  void Promise.all([
    import("./compare-bar"),
    import("./compare-overlay"),
  ]).catch(
    // The components ask again when they are shown, and report it then.
    () => undefined,
  );
}
