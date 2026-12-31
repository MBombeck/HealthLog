import { isCodeDisabledModule, type ModuleKey } from "@/lib/modules/registry";

/**
 * Where each module's switch stands. One source for the person's Modules
 * page, the operator's and the managed-profile form, for the links that lead
 * to a switch, and for the search.
 *
 * Every key has exactly one home: a group of the Modules page, or the page
 * that already holds the module's settings (`groups.test.ts`). The grouping
 * is display only. Nothing is stored for a group, and a group has no switch:
 * it could not tell a part somebody turned off from one it turned off itself.
 */
export interface ModuleGroup {
  id: string;
  /** Null: the group is its one module, with the switch in the row. */
  labelKey: string | null;
  /**
   * The title already names the parts ("Mood & wellbeing"), so the closed
   * row does not list them again.
   */
  titleNamesParts?: true;
  modules: readonly ModuleKey[];
}

/** The rows of the Modules page, in the order and words of the navigation. */
export const MODULE_GROUPS: readonly ModuleGroup[] = [
  {
    id: "measurements",
    labelKey: "nav.measurements",
    modules: ["glucose", "sleep", "recovery", "workouts", "nutrients"],
  },
  { id: "medications", labelKey: null, modules: ["medications"] },
  {
    id: "wellbeing",
    labelKey: "settings.sections.modules.groups.wellbeing",
    titleNamesParts: true,
    modules: ["mood", "mentalHealth"],
  },
  { id: "cycle", labelKey: null, modules: ["cycle"] },
  {
    id: "record",
    labelKey: "nav.groups.record",
    modules: [
      "labs",
      "imaging",
      "illness",
      "seizures",
      "vaccinations",
      "inboundDocuments",
    ],
  },
  {
    id: "analysis",
    labelKey: "nav.groups.analysis",
    modules: ["timeline", "achievements"],
  },
];

interface SwitchPage {
  href: string;
  titleKey: string;
}

/**
 * The modules whose switch is the first row of the page that holds their
 * settings. Those pages stay listed while the module is off, or nobody could
 * turn it on again.
 */
export const MODULE_SWITCH_PAGES: Readonly<
  Partial<Record<ModuleKey, SwitchPage>> & { coach: SwitchPage }
> = {
  insights: {
    href: "/settings/ai",
    titleKey: "settings.sections.ai.title",
  },
  coach: {
    href: "/settings/ai",
    titleKey: "settings.sections.ai.title",
  },
  mcp: {
    href: "/settings/mcp",
    titleKey: "settings.sections.mcp.title",
  },
  environment: {
    href: "/settings/environment",
    titleKey: "settings.sections.environment.title",
  },
  doctorReport: {
    href: "/settings/health-record",
    titleKey: "settings.sections.health-record.title",
  },
};

/**
 * Those modules as one more group, for the two lists that have no page of
 * their own to send them to: the operator's and a managed profile's.
 */
export const MODULE_GROUPS_WITH_REST: readonly ModuleGroup[] = [
  ...MODULE_GROUPS,
  {
    id: "rest",
    labelKey: "settings.sections.modules.groups.rest",
    modules: Object.keys(MODULE_SWITCH_PAGES) as ModuleKey[],
  },
];

/**
 * The groups with the modules a list may show. A module switched off in code
 * has no row, and a group left without one is not drawn.
 */
export function listedModuleGroups(
  groups: readonly ModuleGroup[],
  offered: (key: ModuleKey) => boolean = () => true,
): ModuleGroup[] {
  return groups
    .map((group) => ({
      ...group,
      modules: group.modules.filter(
        (key) => !isCodeDisabledModule(key) && offered(key),
      ),
    }))
    .filter((group) => group.modules.length > 0);
}

/** The `id` of a module's row, on whichever page its switch stands. */
export function moduleRowId(key: ModuleKey): string {
  return `module-${key}`;
}

/** The page of a managed profile that has its Coach switch. */
export const MANAGED_COACH_PAGE = {
  href: "/settings/coach",
  titleKey: "settings.sections.coach.title",
} as const;

/**
 * Where a person turns the module on or off. In a managed profile the
 * switches the guardian has stand on its Modules page, except the Coach's,
 * which has a page of its own.
 */
export function moduleSwitchHref(key: ModuleKey, managed = false): string {
  if (managed && key === "coach") return MANAGED_COACH_PAGE.href;
  const page = managed ? undefined : MODULE_SWITCH_PAGES[key]?.href;
  return `${page ?? "/settings/modules"}#${moduleRowId(key)}`;
}
