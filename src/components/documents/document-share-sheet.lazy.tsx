"use client";

import dynamic from "next/dynamic";
import { useState, type ComponentProps } from "react";

const Sheet = dynamic(
  () => import("./document-share-sheet").then((m) => m.DocumentShareSheet),
  { ssr: false },
);

/**
 * The share sheet, whose form loads with the first share and not with the
 * page. It stays mounted from then on, so closing it keeps its animation.
 */
export function DocumentShareSheet(props: ComponentProps<typeof Sheet>) {
  const [wanted, setWanted] = useState(props.open);
  if (props.open && !wanted) setWanted(true);
  return wanted ? <Sheet {...props} /> : null;
}
