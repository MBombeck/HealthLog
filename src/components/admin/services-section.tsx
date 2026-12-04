"use client";

import { Bell, Globe, Key, MessageCircle } from "lucide-react";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import {
  SettingsCardNote,
  SettingsCardWithNote,
} from "@/components/settings/_card-note";
import { SettingRows } from "@/components/ui/setting-row";
import { useTranslations } from "@/lib/i18n/context";
import { SettingsToggle, useAdminSettings, useUpdateSettings } from "./_shared";

export function ServicesSection() {
  const { t } = useTranslations();
  const { data: settings } = useAdminSettings();
  const updateSettings = useUpdateSettings();

  return (
    <SettingsCardWithNote>
      <SettingsCard flush>
        <SettingsCardHeader
          rows
          icon={Globe}
          title={t("admin.servicesGlobal")}
        />
        <SettingRows>
          <SettingsToggle
            label="Telegram"
            icon={MessageCircle}
            checked={settings?.telegramGlobal ?? true}
            onCheckedChange={(checked) =>
              updateSettings.mutate({ telegramGlobal: checked })
            }
            disabled={updateSettings.isPending}
          />
          <SettingsToggle
            label="ntfy"
            icon={Bell}
            checked={settings?.ntfyGlobal ?? true}
            onCheckedChange={(checked) =>
              updateSettings.mutate({ ntfyGlobal: checked })
            }
            disabled={updateSettings.isPending}
          />
          <SettingsToggle
            label={t("admin.integrationWebPush")}
            icon={Globe}
            checked={settings?.webPushGlobal ?? true}
            onCheckedChange={(checked) =>
              updateSettings.mutate({ webPushGlobal: checked })
            }
            disabled={updateSettings.isPending}
          />
          <SettingsToggle
            label="API"
            icon={Key}
            checked={settings?.apiGlobal ?? true}
            onCheckedChange={(checked) =>
              updateSettings.mutate({ apiGlobal: checked })
            }
            disabled={updateSettings.isPending}
          />
        </SettingRows>
      </SettingsCard>
      <SettingsCardNote reason="operation" slot="admin-services-note">
        {t("admin.servicesGlobalDescription")}
      </SettingsCardNote>
    </SettingsCardWithNote>
  );
}
