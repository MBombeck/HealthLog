"use client";

import { useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { isModuleSettingsPageId } from "@/components/settings/module-settings-page-ids";
import { ModuleToggleRow } from "@/components/settings/module-toggle-row";
import { SettingsCard } from "@/components/settings/settings-card";
import type { ShareLinkSummary } from "@/components/settings/share-link-create-form";
import { ConfirmDialog } from "@/components/ui/confirm-button";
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
import { queryKeys } from "@/lib/query-keys";

/**
 * The person's own module switches, wherever they stand: the Modules page
 * and the pages that hold a module's settings (`MODULE_SWITCH_PAGES`).
 *
 * `row(key)` draws one. A switch writes the module map, except for the two
 * modules with a setting of their own behind them (`useModuleToggle`). What
 * the operator turned off for the whole server is locked with its reason.
 *
 * `dialog` has to be rendered once beside the rows: turning the doctor report
 * off cuts every open share link down to its documents, so while such a link
 * exists the switch asks first. A failed look at the links asks as well.
 */
export function useModuleSwitches(options?: {
  onToggled?: (vars: { key: ModuleKey; enabled: boolean }) => void;
}): { row: (key: ModuleKey) => ReactNode; dialog: ReactNode } {
  const { t } = useTranslations();
  const { user } = useAuth();
  const coach = useAiCapability("coach");
  const queryClient = useQueryClient();
  const toggle = useModuleToggle(options);
  const isEnabled = useModuleEnabledState();
  const [asking, setAsking] = useState(false);
  const moduleAvailability = user?.moduleAvailability ?? {};

  const change = async (key: ModuleKey, enabled: boolean) => {
    if (key === "doctorReport" && !enabled) {
      const open = await queryClient
        .fetchQuery({
          queryKey: queryKeys.shareLinks(),
          staleTime: 0,
          queryFn: () =>
            apiGet<{ shareLinks: ShareLinkSummary[] }>("/api/share-links").then(
              (data) => data.shareLinks,
            ),
        })
        .then((links) => links.some((link) => link.active))
        .catch(() => true);
      if (open) {
        setAsking(true);
        return;
      }
    }
    toggle.mutate({ key, enabled });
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
        onToggle={(next) => void change(key, next)}
      />
    );
  };

  const dialog = (
    <ConfirmDialog
      open={asking}
      onOpenChange={setAsking}
      title={t("settings.sections.modules.doctorReportOff.title")}
      body={t("settings.sections.modules.doctorReportOff.body")}
      confirmLabel={t("settings.sections.modules.doctorReportOff.confirm")}
      onConfirm={() => toggle.mutate({ key: "doctorReport", enabled: false })}
      slot="doctor-report-off"
    />
  );

  return { row, dialog };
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
