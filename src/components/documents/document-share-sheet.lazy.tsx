"use client";

import dynamic from "next/dynamic";

import { openOnDemand } from "@/components/ui/open-on-demand";

/** The share sheet, whose form loads with the first share. */
export const DocumentShareSheet = openOnDemand(
  dynamic(
    () => import("./document-share-sheet").then((m) => m.DocumentShareSheet),
    { ssr: false },
  ),
);
