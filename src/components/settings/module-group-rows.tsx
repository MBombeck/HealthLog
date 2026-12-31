"use client";

import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import type { LucideIcon } from "lucide-react";

import { DESTINATION_ICONS as ICON } from "@/components/layout/destination-icons";
import { Disclosure } from "@/components/ui/disclosure";
import { SettingRows } from "@/components/ui/setting-row";
import { useTranslations } from "@/lib/i18n/context";
import type { ModuleGroup } from "@/lib/modules/groups";
import { MODULE_REGISTRY, type ModuleKey } from "@/lib/modules/registry";

const GROUP_ICONS: Record<string, LucideIcon> = {
  measurements: ICON.measurements,
  wellbeing: ICON.mood,
  record: ICON.medicalHistory,
  analysis: ICON.insights,
  rest: ICON.modules,
};

/** Under this name the page's history entry lists its open groups. */
const OPEN_GROUPS = "openModuleGroups";

function openGroups(): string[] {
  const stored: unknown = window.history.state?.[OPEN_GROUPS];
  return Array.isArray(stored) ? stored : [];
}

/**
 * Written to the history entry, so Back from a module's own page finds the
 * groups as they were left, and a fresh visit finds them closed.
 */
function rememberGroup(id: string, open: boolean) {
  const others = openGroups().filter((other) => other !== id);
  window.history.replaceState(
    { ...window.history.state, [OPEN_GROUPS]: open ? [...others, id] : others },
    "",
  );
}

/**
 * Opens the groups Back should find open, and the group a linked module sits
 * in, whose row it brings into view, on arrival and when only the hash
 * changes. A closed group hides its rows, so the browser's own jump would
 * find nothing to scroll to.
 */
function useOpenGroups(list: RefObject<HTMLDivElement | null>) {
  // Before paint, or the browser restores the scroll position of a page that
  // is still short.
  useLayoutEffect(() => {
    for (const id of openGroups()) {
      const group = list.current?.querySelector<HTMLDetailsElement>(
        `details[data-module-group="${CSS.escape(id)}"]`,
      );
      if (group) group.open = true;
    }
  }, [list]);
  useEffect(() => {
    const reveal = () => {
      const id = window.location.hash.slice(1);
      if (!id.startsWith("module-")) return;
      const row = document.getElementById(id);
      const group = row?.closest("details");
      if (group) group.open = true;
      row?.scrollIntoView({ block: "center" });
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, []);
}

/**
 * What a closed group says about its parts: the one that is switched off, or
 * how many are, so a person who misses an area finds the group it is in. With
 * every part on, their names.
 */
function useGroupValue(isOn: (key: ModuleKey) => boolean) {
  const { t } = useTranslations();
  const name = (key: ModuleKey) => t(MODULE_REGISTRY[key].labelKey);
  return ({ modules, titleNamesParts }: ModuleGroup) => {
    const off = modules.filter((key) => !isOn(key));
    if (off.length > 1) {
      return t("settings.sections.modules.partsOff", { count: off.length });
    }
    if (off.length === 1) {
      return t("settings.sections.modules.partOff", { name: name(off[0]) });
    }
    return titleNamesParts ? undefined : modules.map(name).join(", ");
  };
}

/**
 * The module list: a row per group that opens in place, and a plain switch
 * row where a group is one module. The person's Modules page, the operator's
 * and the managed-profile form differ only in the row they draw per module.
 *
 * The rows of a closed group stay in the page, so a form around the list
 * still submits every switch.
 */
export function ModuleGroupRows({
  groups,
  isOn,
  renderRow,
}: {
  groups: readonly ModuleGroup[];
  /** What the module's switch shows right now. */
  isOn: (key: ModuleKey) => boolean;
  renderRow: (key: ModuleKey) => ReactNode;
}) {
  const { t } = useTranslations();
  const list = useRef<HTMLDivElement>(null);
  useOpenGroups(list);
  const groupValue = useGroupValue(isOn);
  return (
    <SettingRows ref={list} data-slot="module-groups">
      {groups.map((group) => {
        const { id, labelKey, modules } = group;
        const rows = modules.map((key) => (
          <Fragment key={key}>{renderRow(key)}</Fragment>
        ));
        if (labelKey === null) return rows;
        return (
          <Disclosure
            key={id}
            row
            icon={GROUP_ICONS[id]}
            data-module-group={id}
            onToggle={(event) => rememberGroup(id, event.currentTarget.open)}
            summary={t(labelKey)}
            value={groupValue(group)}
          >
            {rows}
          </Disclosure>
        );
      })}
    </SettingRows>
  );
}
