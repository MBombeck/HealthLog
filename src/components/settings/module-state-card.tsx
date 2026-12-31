"use client";

/**
 * A module's on/off state on a page that tunes it, as one row that leads to
 * its one switch (`moduleSwitchHref`): the name, the state, a chevron. A
 * second switch here would be two controls for one state.
 */

import type { LucideIcon } from "lucide-react";

import { SettingsLinkRowsCard } from "@/components/settings/_link-rows-card";
import { StatusChip } from "@/components/ui/status-chip";
import { moduleSwitchHref } from "@/lib/modules/groups";
import type { ModuleKey } from "@/lib/modules/registry";

export function ModuleStateCard({
  moduleKey,
  enabled,
  icon,
  title,
  anchor,
  slot,
  rows,
}: {
  moduleKey: ModuleKey;
  enabled: boolean;
  icon: LucideIcon;
  title: string;
  anchor: string;
  slot: string;
  /** Further rows under the state row. */
  rows?: React.ReactNode;
}) {
  return (
    <SettingsLinkRowsCard
      data-slot={slot}
      data-enabled={enabled ? "true" : "false"}
      links={[
        {
          anchor,
          href: moduleSwitchHref(moduleKey),
          icon,
          label: title,
          value: <StatusChip tone={enabled ? "active" : "off"} />,
        },
      ]}
    >
      {rows}
    </SettingsLinkRowsCard>
  );
}
