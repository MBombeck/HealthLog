"use client";

/**
 * Settings > Health record: the way to the emergency card, beside the other
 * ways the record leaves the app (the report, the clinician links, the care
 * calendar). The card is a page of its own (`/emergency-card`, also in the
 * account menu); this row is here because its QR link is one more door out of
 * the record, and that is where people look for those.
 */
import { HeartPulse } from "lucide-react";

import { SettingsLinkRowsCard } from "@/components/settings/_link-rows-card";
import { useTranslations } from "@/lib/i18n/context";

export function EmergencyCardEntryCard() {
  const { t } = useTranslations();
  return (
    <SettingsLinkRowsCard
      data-slot="emergency-card-entry-card"
      links={[
        {
          anchor: "emergency-card",
          href: "/emergency-card",
          icon: HeartPulse,
          label: t("nav.emergencyCard"),
        },
      ]}
    />
  );
}
