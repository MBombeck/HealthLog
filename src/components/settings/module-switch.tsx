"use client";

import type { ReactNode } from "react";

import { isModuleSettingsPageId } from "@/components/settings/module-settings-page-ids";
import { ModuleToggleRow } from "@/components/settings/module-toggle-row";
import { SettingsCard } from "@/components/settings/settings-card";
import type { ShareLinkSummary } from "@/components/settings/share-link-create-form";
import { useDoctorReportOff } from "@/components/settings/use-doctor-report-off";
import { SettingRows } from "@/components/ui/setting-row";
import { useAiCapability } from "@/hooks/use-ai-capability";
import { useAuth } from "@/hooks/use-auth";
import {
  useModuleEnabledState,
  useModuleToggle,
} from "@/hooks/use-module-toggle";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { apiGet } from "@/lib/api/api-fetch";
import { useTranslations } from "@/lib/i18n/context";
import {
  MODULE_REGISTRY,
  moduleDelegatesTo,
  type ModuleKey,
} from "@/lib/modules/registry";

/**
 * The person's own module switches, wherever they stand: the Modules page
 * and the pages that hold a module's settings (`MODULE_SWITCH_PAGES`).
 *
 * `row(key)` draws one. A switch writes the module map, except for the two
 * modules with a setting of their own behind them (`useModuleToggle`). What
 * the operator turned off for the whole server is locked with its reason.
 *
 * `dialog` has to be rendered once beside the rows: the doctor report's
 * switch asks before it touches open share links (`useDoctorReportOff`).
 */
export function useModuleSwitches(options?: {
  onToggled?: (vars: { key: ModuleKey; enabled: boolean }) => void;
}): {
  row: (key: ModuleKey) => ReactNode;
  isOn: (key: ModuleKey) => boolean;
  dialog: ReactNode;
} {
  const { t } = useTranslations();
  const { user } = useAuth();
  const coach = useAiCapability("coach");
  const toggle = useModuleToggle(options);
  const isEnabled = useModuleEnabledState();
  const reportOff = useDoctorReportOff((signal) =>
    apiGet<{ shareLinks: ShareLinkSummary[] }>("/api/share-links", {
      signal,
    }).then((data) => data.shareLinks.some((link) => link.active)),
  );
  const moduleAvailability = user?.moduleAvailability ?? {};

  const change = (key: ModuleKey, enabled: boolean) => {
    const write = () => toggle.mutate({ key, enabled });
    if (key === "doctorReport" && !enabled) reportOff.request(write);
    else write();
  };

  const row = (key: ModuleKey) => {
    // For the coach the operator's layer is the operator's Coach switch, read
    // off the resolved capability; for everything else it is the server-wide
    // availability.
    const offByOperator =
      moduleDelegatesTo(key) === "coach"
        ? coach.reason === "operator_disabled"
        : moduleAvailability[key] === false;
    return (
      <ModuleToggleRow
        key={key}
        moduleKey={key}
        enabled={isEnabled(key)}
        pending={
          toggle.isWriting(key) || (key === "doctorReport" && reportOff.looking)
        }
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
        onToggle={(next) => change(key, next)}
      />
    );
  };

  return { row, isOn: isEnabled, dialog: reportOff.dialog };
}

/**
 * The first card of a settings page that holds its module's switch. Nothing
 * inside somebody else's record: the switch is the signed-in person's own.
 */
export function ModuleSwitchCard({
  modules,
  anchor,
  children,
}: {
  modules: readonly [ModuleKey, ...ModuleKey[]];
  /** The card's own address, for the search. */
  anchor?: string;
  /** Under the rows, in the card's inset. */
  children?: ReactNode;
}) {
  const { t } = useTranslations();
  const { inSharedRecord } = useRecordCapabilities();
  const { row, dialog } = useModuleSwitches();
  if (inSharedRecord) return null;
  return (
    <SettingsCard
      as="section"
      flush
      id={anchor}
      className="scroll-mt-28"
      data-slot="module-switch-card"
      aria-label={modules
        .map((key) => t(MODULE_REGISTRY[key].labelKey))
        .join(", ")}
    >
      <SettingRows>{modules.map(row)}</SettingRows>
      {children}
      {dialog}
    </SettingsCard>
  );
}
