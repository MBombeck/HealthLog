"use client";

import dynamic from "next/dynamic";

import type { ModuleKey } from "@/lib/modules/registry";

// The map from a type to its area reads the signal registry, so it loads with
// the first result that needs it and not with the page.
const AreaOffList = dynamic(
  () => import("./area-off-list").then((m) => m.AreaOffList),
  { ssr: false },
);

/**
 * What came in but shows nowhere: one row per area that is switched off while
 * an import or a connected source brought values for it, with the switch.
 * Every import result and connection sheet ends with this. Nothing is
 * switched on by itself, and an area the operator removed gets no row.
 */
export function AreaOffRows({
  types = [],
  modules = [],
}: {
  /** Measurement types (or a source's pseudo-types) that were written. */
  types?: readonly string[];
  /** Areas written to that are no measurement type. */
  modules?: readonly ModuleKey[];
}) {
  if (types.length === 0 && modules.length === 0) return null;
  return <AreaOffList types={types} modules={modules} />;
}
