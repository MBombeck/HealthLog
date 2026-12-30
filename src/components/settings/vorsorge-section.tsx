"use client";

import { useContextLinks } from "@/components/layout/context-links";
import { PageFoot } from "@/components/layout/page-foot";
import { VorsorgeSettings } from "@/components/measurement-reminders/vorsorge-settings";
import { useTranslations } from "@/lib/i18n/context";

/**
 * Settings > Arrangement > Checkups: order and view. The wrench on Check-ups
 * opens this page, so the rest of what belongs to it (the reminder switches,
 * the screening hints, the care calendar) is linked at the foot, as every
 * Arrangement page links to its module's settings.
 */
export function VorsorgeSection() {
  const { t } = useTranslations();
  const links = useContextLinks("/care");

  return (
    <div className="space-y-4">
      <VorsorgeSettings />
      <PageFoot
        links={links.map((link) => ({
          href: link.href,
          label: t(link.labelKey),
        }))}
      />
    </div>
  );
}
