"use client";

/**
 * Settings, "Modules": which areas HealthLog shows. One row per module
 * (`ModuleToggleRow`), in the order of `LISTED_MODULE_KEYS`, which the
 * operator's page shares.
 *
 * A switch writes the module map, except for the two modules that have a
 * setting of their own behind them: coach drives `User.disableCoach`, cycle
 * drives `cycleTrackingEnabled` (`useModuleToggle`), so there is one source
 * of truth for each. Every write refreshes the account payload, and with it
 * the navigation, the Insights pills and the dashboard tiles.
 *
 * What the operator turned off for the whole server is locked with its
 * reason: a person cannot turn it back on.
 */

import { useState } from "react";

import { SettingsCard } from "@/components/settings/settings-card";
import {
  SettingsCardNote,
  SettingsCardWithNote,
} from "@/components/settings/_card-note";
import { SettingRows } from "@/components/ui/setting-row";
import { ModuleToggleRow } from "@/components/settings/module-toggle-row";
import { isModuleSettingsPageId } from "@/components/settings/module-settings-page-ids";
import { TimelineReadinessSheet } from "@/components/timeline/readiness-sheet.lazy";
import { useAuth } from "@/hooks/use-auth";
import { useAiCapability } from "@/hooks/use-ai-capability";
import {
  useModuleEnabledState,
  useModuleToggle,
} from "@/hooks/use-module-toggle";
import { useTranslations } from "@/lib/i18n/context";
import {
  LISTED_MODULE_KEYS,
  MODULE_REGISTRY,
  moduleDelegatesTo,
} from "@/lib/modules/registry";

export function ModulesSection() {
  const { t } = useTranslations();
  const { user } = useAuth();
  const coach = useAiCapability("coach");
  // v1.42 (#613) — switching the timeline on opens its readiness inventory:
  // an honest look at what it can already show, with one link per gap,
  // before the person goes there. It blocks nothing.
  const [readinessOpen, setReadinessOpen] = useState(false);

  const moduleAvailability = user?.moduleAvailability ?? {};

  const toggle = useModuleToggle({
    onToggled: (vars) => {
      if (vars.key === "timeline" && vars.enabled) setReadinessOpen(true);
    },
  });
  const isEnabled = useModuleEnabledState();

  // What switching a module off does stands once under the card: the rows
  // do not show that the data stays.
  return (
    <SettingsCardWithNote>
      <SettingsCard
        as="section"
        flush
        aria-label={t("settings.sections.modules.title")}
      >
        <SettingRows>
          {LISTED_MODULE_KEYS.map((key) => {
            // For the coach the operator's layer is the operator's Coach
            // switch, read off the resolved capability; for everything else
            // it is the server-wide availability.
            const offByOperator =
              moduleDelegatesTo(key) === "coach"
                ? coach.reason === "operator_disabled"
                : moduleAvailability[key] === false;
            return (
              <ModuleToggleRow
                key={key}
                moduleKey={key}
                enabled={isEnabled(key)}
                pending={toggle.isPending}
                settingsHref={
                  isModuleSettingsPageId(key)
                    ? `/settings/modules/${key}`
                    : MODULE_REGISTRY[key].managedAt?.href
                }
                disabledReason={
                  offByOperator
                    ? t("settings.sections.modules.operatorDisabled")
                    : undefined
                }
                onToggle={(next) => toggle.mutate({ key, enabled: next })}
              />
            );
          })}
        </SettingRows>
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
