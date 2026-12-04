"use client";

/**
 * The way from a module's arrangement page (`/settings/layout/<id>`) to its
 * own page under Modules, for the modules that have one.
 *
 * Kept apart from `module-settings-pages.tsx` so the arrangement route ships
 * the row it renders, not the labs, mood and injection-site settings that
 * module holds.
 */

import { SlidersHorizontal } from "lucide-react";

import { SettingsLinkRowsCard } from "@/components/settings/_link-rows-card";
import { useTranslations } from "@/lib/i18n/context";
import type { ModuleSettingsPageId } from "./module-settings-page-ids";

export function ModuleSettingsLinkCard({ id }: { id: ModuleSettingsPageId }) {
  const { t } = useTranslations();
  return (
    <SettingsLinkRowsCard
      data-slot="arrangement-module-settings-link"
      links={[
        {
          href: `/settings/modules/${id}`,
          icon: SlidersHorizontal,
          label: t("settings.sections.modules.pages.moduleSettingsTitle"),
        },
      ]}
    />
  );
}
