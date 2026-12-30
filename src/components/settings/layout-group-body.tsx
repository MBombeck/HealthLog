"use client";

import type { ComponentType } from "react";
import dynamic from "next/dynamic";

import { Skeleton } from "@/components/ui/skeleton";

/**
 * The arrangement editor of one layout group, loaded on demand.
 *
 * `/settings/layout/<id>` shows one group, so each editor is a chunk of its
 * own: a static import of them all put every editor on the first load of
 * every arrangement page and, through the group list, on the settings hub.
 * The ids are those of `LAYOUT_GROUPS` (`layout-groups.ts`), which stays
 * free of component imports so a server component can read it.
 */
const LOADERS: Record<string, () => Promise<ComponentType>> = {
  dashboard: () =>
    import("./dashboard-section").then((m) => m.DashboardSection),
  insights: () => import("./insights-section").then((m) => m.InsightsSection),
  medications: () =>
    import("./medications-section").then((m) => m.MedicationsSection),
  labs: () =>
    import("@/components/labs/labs-settings").then((m) => m.LabsSettings),
  illness: () =>
    import("@/components/illness/illness-settings").then(
      (m) => m.IllnessSettings,
    ),
  documents: () =>
    import("./documents-section").then((m) => m.DocumentsSection),
  checkups: () => import("./vorsorge-section").then((m) => m.VorsorgeSection),
  vaccinations: () =>
    import("./display-rows-sections").then(
      (m) => m.VaccinationsArrangementSection,
    ),
  workouts: () =>
    import("./display-rows-sections").then((m) => m.WorkoutsArrangementSection),
};

/** The editor's place while its chunk loads. */
function BodyLoading() {
  return (
    <div data-slot="layout-group-loading">
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}

export const LAYOUT_GROUP_BODY_IDS: readonly string[] = Object.keys(LOADERS);

const BODIES = Object.fromEntries(
  Object.entries(LOADERS).map(([id, load]) => [
    id,
    dynamic(load, { loading: BodyLoading }),
  ]),
) as Record<string, ComponentType>;

export function LayoutGroupBody({ id }: { id: string }) {
  const Body = BODIES[id];
  return Body ? <Body /> : null;
}
