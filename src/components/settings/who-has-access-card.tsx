"use client";

/**
 * Settings > Data & privacy: every way into the record, in one list.
 *
 * Each door is managed where it lives (other accounts under Shared access,
 * clinician links and the care calendar under Health record, the QR link on
 * the emergency card, tokens and the connector under Connections, signed-in
 * devices under Security). Somebody asking "who can open my record right now"
 * should not have to know eight pages, so this card names each door as a row
 * that leads to the place that shows and revokes it. It writes nothing and reads nothing:
 * the counts and states stay on the pages that own them.
 */
import { DoorOpen } from "lucide-react";

import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { SettingLinkRow } from "@/components/ui/setting-link-row";
import { SettingRows } from "@/components/ui/setting-row";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";
import type { ModuleKey } from "@/lib/modules/registry";

/** The doors, in the order a person thinks of them: people, links, machines. */
export const ACCESS_DOORS: ReadonlyArray<{
  id: string;
  href: string;
  /** Shown only while this module is on. */
  module?: ModuleKey;
}> = [
  { id: "accounts", href: "/settings/access#shared-by-you" },
  { id: "shareLinks", href: "/settings/health-record#sharing" },
  { id: "emergencyCard", href: "/emergency-card" },
  { id: "careCalendar", href: "/settings/health-record#calendar" },
  { id: "cycleCalendar", href: "/cycle?tab=settings", module: "cycle" },
  { id: "apiTokens", href: "/settings/api#api-tokens" },
  { id: "mcp", href: "/settings/mcp#mcp-connections" },
  { id: "sessions", href: "/settings/security#sessions" },
];

export function WhoHasAccessCard() {
  const { t } = useTranslations();
  const { user } = useAuth();
  const k = "settings.privacy.whoHasAccess";
  const doors = ACCESS_DOORS.filter(
    (door) => !door.module || user?.modules?.[door.module] !== false,
  );
  return (
    <SettingsCard flush data-slot="who-has-access">
      <SettingsCardHeader
        rows
        anchor="who-has-access"
        icon={DoorOpen}
        title={t(`${k}.title`)}
      />
      <SettingRows>
        {doors.map((door) => (
          <SettingLinkRow
            key={door.id}
            data-slot={`who-has-access-${door.id}`}
            href={door.href}
            label={t(`${k}.doors.${door.id}.title`)}
          />
        ))}
      </SettingRows>
    </SettingsCard>
  );
}
