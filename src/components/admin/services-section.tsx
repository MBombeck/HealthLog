"use client";

import { Bell, Globe, Key, MessageCircle } from "lucide-react";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import {
  SettingsCardNote,
  SettingsCardWithNote,
} from "@/components/settings/_card-note";
import { CardQueryBody } from "@/components/settings/_card-query-body";
import { SettingRows } from "@/components/ui/setting-row";
import { useTranslations } from "@/lib/i18n/context";
import { SettingsToggle, useAdminSettings, useUpdateSettings } from "./_shared";

export function ServicesSection() {
  const { t } = useTranslations();
  const settingsQuery = useAdminSettings();
  const settings = settingsQuery.data;
  const updateSettings = useUpdateSettings();

  return (
    <SettingsCardWithNote>
      <SettingsCard flush>
        <SettingsCardHeader
          rows
          icon={Globe}
          title={t("admin.servicesGlobal")}
        />
        <CardQueryBody flush query={settingsQuery} slot="admin-services">
          {settings && (
            <SettingRows>
              <SettingsToggle
                label="Telegram"
                icon={MessageCircle}
                checked={settings.telegramGlobal}
                onCheckedChange={(checked) =>
                  updateSettings.mutate({ telegramGlobal: checked })
                }
                disabled={updateSettings.isPending}
              />
              <SettingsToggle
                label="ntfy"
                icon={Bell}
                checked={settings.ntfyGlobal}
                onCheckedChange={(checked) =>
                  updateSettings.mutate({ ntfyGlobal: checked })
                }
                disabled={updateSettings.isPending}
              />
              <SettingsToggle
                label={t("admin.integrationWebPush")}
                icon={Globe}
                checked={settings.webPushGlobal}
                onCheckedChange={(checked) =>
                  updateSettings.mutate({ webPushGlobal: checked })
                }
                disabled={updateSettings.isPending}
              />
              <SettingsToggle
                label="API"
                icon={Key}
                checked={settings.apiGlobal}
                onCheckedChange={(checked) =>
                  updateSettings.mutate({ apiGlobal: checked })
                }
                disabled={updateSettings.isPending}
              />
            </SettingRows>
          )}
        </CardQueryBody>
      </SettingsCard>
      <SettingsCardNote reason="operation" slot="admin-services-note">
        {t("admin.servicesGlobalDescription")}
      </SettingsCardNote>
    </SettingsCardWithNote>
  );
}
