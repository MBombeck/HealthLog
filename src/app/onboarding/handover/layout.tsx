import type { ReactNode } from "react";

import { routeTitleMetadata } from "@/lib/navigation/route-title-metadata";

/** The page is a client component; its title comes from here. */
export function generateMetadata() {
  return routeTitleMetadata("recordSharing.handoverDecision.title");
}

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
