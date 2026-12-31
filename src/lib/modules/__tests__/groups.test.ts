import { describe, expect, it } from "vitest";

import { forwardedAnchorTarget } from "@/components/settings/settings-anchor-forward";
import {
  MODULE_GROUPS,
  MODULE_GROUPS_WITH_REST,
  MODULE_SWITCH_PAGES,
  listedModuleGroups,
  moduleSwitchHref,
} from "@/lib/modules/groups";
import { MODULE_KEYS } from "@/lib/modules/registry";
import { surfaceModule } from "@/lib/modules/surface";

describe("where a module's switch stands", () => {
  it("gives every module exactly one home", () => {
    const homes = [
      ...MODULE_GROUPS.flatMap((group) => group.modules),
      ...Object.keys(MODULE_SWITCH_PAGES),
    ];
    expect([...homes].sort()).toEqual([...MODULE_KEYS].sort());
  });

  it("shows every module once where the operator and a guardian see the whole list", () => {
    const listed = MODULE_GROUPS_WITH_REST.flatMap((group) => group.modules);
    expect([...listed].sort()).toEqual([...MODULE_KEYS].sort());
  });

  it("heads every group of several modules, and none of a single one", () => {
    for (const { id, labelKey, modules } of MODULE_GROUPS_WITH_REST) {
      expect(labelKey === null, id).toBe(modules.length === 1);
    }
  });

  it("keeps a page that holds a switch reachable while its module is off", () => {
    for (const [key, page] of Object.entries(MODULE_SWITCH_PAGES)) {
      const slug = page.href.replace("/settings/", "");
      expect(surfaceModule(`settings:${slug}`), key).toBeUndefined();
    }
  });

  it("forwards an old link to a moved switch, and leaves the others", () => {
    for (const key of MODULE_KEYS) {
      const target = forwardedAnchorTarget(
        "/settings/modules",
        `#module-${key}`,
      );
      expect(target, key).toBe(
        MODULE_SWITCH_PAGES[key] ? moduleSwitchHref(key) : null,
      );
    }
  });

  it("drops a group whose modules a list does not offer", () => {
    const groups = listedModuleGroups(MODULE_GROUPS, (key) => key === "mood");
    expect(groups.map((g) => [g.id, g.modules])).toEqual([
      ["wellbeing", ["mood"]],
    ]);
  });
});
