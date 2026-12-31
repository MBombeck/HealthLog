"use client";

/**
 * Settings, "Modules": which areas HealthLog shows. Six rows in the order of
 * the main navigation (`MODULE_GROUPS`); a row with parts opens in place and
 * every part keeps its own switch. The AI, the MCP connector, location and
 * weather and the doctor report have theirs on their own pages
 * (`MODULE_SWITCH_PAGES`); an old link to one here is forwarded.
 *
 * Every write refreshes the account payload, and with it the navigation, the
 * Insights pills and the dashboard tiles.
 */

import { useState } from "react";

import { SettingsCard } from "@/components/settings/settings-card";
import {
  SettingsCardNote,
  SettingsCardWithNote,
} from "@/components/settings/_card-note";
import { ModuleGroupRows } from "@/components/settings/module-group-rows";
import { useModuleSwitches } from "@/components/settings/module-switch";
import { TimelineReadinessSheet } from "@/components/timeline/readiness-sheet.lazy";
import { useTranslations } from "@/lib/i18n/context";
import { MODULE_GROUPS, listedModuleGroups } from "@/lib/modules/groups";

export function ModulesSection() {
  const { t } = useTranslations();
  // v1.42 (#613) — switching the timeline on opens its readiness inventory:
  // an honest look at what it can already show, with one link per gap,
  // before the person goes there. It blocks nothing.
  const [readinessOpen, setReadinessOpen] = useState(false);
  const { row, isOn, dialog } = useModuleSwitches({
    onToggled: (vars) => {
      if (vars.key === "timeline" && vars.enabled) setReadinessOpen(true);
    },
  });

  // What switching a module off does stands once under the card: the rows
  // do not show that the data stays.
  return (
    <SettingsCardWithNote>
      <SettingsCard
        as="section"
        flush
        aria-label={t("settings.sections.modules.title")}
      >
        <ModuleGroupRows
          groups={listedModuleGroups(MODULE_GROUPS)}
          isOn={isOn}
          renderRow={row}
        />
        {dialog}
        <TimelineReadinessSheet
          open={readinessOpen}
          onOpenChange={setReadinessOpen}
        />
      </SettingsCard>
      <SettingsCardNote reason="operation" slot="modules-toggle-note">
        {t("settings.sections.modules.toggleable.description")}
      </SettingsCardNote>
    </SettingsCardWithNote>
  );
}
