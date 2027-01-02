"use client";

import { insightsPageTitleKey } from "@/components/insights/insights-page-title";
import { NAV_DESTINATIONS } from "@/components/layout/nav-model";
import { BackLink } from "@/components/ui/back-link";
import { useTranslations } from "@/lib/i18n/context";

/**
 * The way back from a module's page under Settings: to the page whose wrench
 * led here, by its name, or to the settings list it stands in
 * (`href` / `labelKey`).
 *
 * `origin` comes from the address (`settings-origin.ts`), so only a page the
 * navigation knows, or one of the Insights pages, is ever linked.
 */
export function SettingsHubBackLink({
  href,
  labelKey,
  origin,
}: {
  href: string;
  labelKey: string;
  /** The `from` of the address, as it stands there. */
  origin?: string | string[];
}) {
  const { t } = useTranslations();
  const back = typeof origin === "string" ? originPage(origin) : null;
  return (
    <BackLink
      href={back?.href ?? href}
      label={t(back?.labelKey ?? labelKey)}
      dataSlot="settings-hub-back-link"
    />
  );
}

/** The page an origin names, or null for one the app does not have. */
function originPage(origin: string): { href: string; labelKey: string } | null {
  const destination = NAV_DESTINATIONS.find((d) => d.href === origin);
  if (destination) return { href: origin, labelKey: destination.tKey };
  const labelKey = /^[\w/-]+$/.test(origin)
    ? insightsPageTitleKey(origin)
    : null;
  return labelKey ? { href: origin, labelKey } : null;
}
