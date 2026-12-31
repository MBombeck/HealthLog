import type { ModuleKey } from "@/lib/modules/registry";
import { surfaceModule } from "@/lib/modules/surface";

/**
 * v1.25.11 (#148) — single source of truth for the "Layout" (slug
 * `layout`) hub + its per-module subpages.
 *
 * "How my app looks and is arranged" was scattered across several unrelated
 * settings sections. The `layout` slug is the one front door. v1.25.7 stacked
 * every module's view/sort surface inline on a single page; #148 splits that
 * back into a HUB → SUBPAGE model: `/settings/layout` lists the modules as
 * clickable rows, and each row opens `/settings/layout/<id>`, which renders
 * ONLY that module's section with a "← Layout" back-link.
 *
 * Every display choice the server stores has a row here
 * (`arrangement-coverage-guard.test.ts`).
 *
 * This module is intentionally NOT `"use client"`: the client hub
 * (`layout-section.tsx`) AND the server subpage route
 * (`app/settings/layout/[module]/page.tsx`, which reads `LAYOUT_GROUP_IDS` in
 * `generateStaticParams()`) both consume it, so its array values must stay
 * usable on the server. It holds references to the `"use client"` section
 * components, which a server component renders as ordinary client boundaries.
 *
 * v1.44 — the hub holds order and view only ("Arrangement"). The mood tags
 * (their row leads to the module page), the labs biomarker catalog and text recognition, and the
 * injection sites moved to the module pages under Settings > Modules
 * (`module-settings-pages.tsx`); `/settings/layout/mood` redirects there.
 *
 * Each module section keeps its module-gate: a disabled module's row / subpage
 * does not render, read from the resolved `useAuth().user.modules` map (the
 * same map the nav, the Modules hub, and the Insights pills gate off). The gate
 * fails OPEN (`!== false`) so a stale `/me` payload never blanks an entry.
 * Vorsorge (preventive-care reminders) is not a toggleable module, so it always
 * shows.
 */
export interface LayoutGroup {
  /** Stable id — the subpage path segment (`/settings/layout/<id>`). */
  id: string;
  /** The row's name and the page's title. */
  titleKey: string;
  /**
   * Set when the order is arranged on another page: the hub's row leads
   * there and the group has no page of its own here.
   */
  href?: string;
}

/**
 * The module a layout group belongs to, from the one surface map
 * (`settings-layout:<id>`), or `undefined` for a group that is always shown.
 * The row and its sub-page render only while that module is on (fail-open,
 * `!== false`).
 */
export function layoutGroupModule(id: string): ModuleKey | undefined {
  return surfaceModule(`settings-layout:${id}`);
}

export const LAYOUT_GROUPS: ReadonlyArray<LayoutGroup> = [
  {
    id: "dashboard",
    titleKey: "settings.sections.layout.dashboard.title",
  },
  {
    id: "insights",
    titleKey: "settings.sections.layout.insights.title",
  },
  {
    id: "medications",
    titleKey: "settings.sections.layout.medications.title",
  },
  {
    id: "labs",
    titleKey: "settings.sections.layout.labs.title",
  },
  {
    id: "illness",
    titleKey: "settings.sections.layout.illness.title",
  },
  {
    id: "documents",
    titleKey: "settings.sections.layout.documents.title",
  },
  {
    // The address read `vorsorge` in every language; that one redirects.
    id: "checkups",
    titleKey: "settings.sections.layout.checkups.title",
  },
  { id: "vaccinations", titleKey: "modules.vaccinations.label" },
  { id: "workouts", titleKey: "modules.workouts.label" },
  {
    // The groups and tags are ordered in the list that creates, renames and
    // hides them; a second list for the order alone would double it.
    id: "mood",
    titleKey: "modules.mood.label",
    href: "/settings/modules/mood",
  },
];

/** Ordered list of the subpage path segments — server-safe for `generateStaticParams()`. */
export const LAYOUT_GROUP_IDS: readonly string[] = LAYOUT_GROUPS.filter(
  (group) => !group.href,
).map((group) => group.id);

export function isLayoutGroupId(value: string): boolean {
  return LAYOUT_GROUP_IDS.includes(value);
}
