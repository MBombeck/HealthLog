"use client";

import { Fragment, useEffect, type ReactNode } from "react";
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

/**
 * Opens the group a linked module sits in and brings its row into view, on
 * arrival and when only the hash changes. A closed group hides its rows, so
 * the browser's own jump would find nothing to scroll to.
 */
function useRevealLinkedModule() {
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
 * The module list: a row per group that opens in place, and a plain switch
 * row where a group is one module. The person's Modules page, the operator's
 * and the managed-profile form differ only in the row they draw per module.
 *
 * The rows of a closed group stay in the page, so a form around the list
 * still submits every switch.
 */
export function ModuleGroupRows({
  groups,
  renderRow,
}: {
  groups: readonly ModuleGroup[];
  renderRow: (key: ModuleKey) => ReactNode;
}) {
  const { t } = useTranslations();
  useRevealLinkedModule();
  return (
    <SettingRows data-slot="module-groups">
      {groups.map(({ id, labelKey, titleNamesParts, modules }) => {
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
            summary={t(labelKey)}
            value={
              titleNamesParts
                ? undefined
                : modules
                    .map((key) => t(MODULE_REGISTRY[key].labelKey))
                    .join(", ")
            }
          >
            {rows}
          </Disclosure>
        );
      })}
    </SettingRows>
  );
}
