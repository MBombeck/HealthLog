"use client";

import { BackLink } from "@/components/ui/back-link";
import { useTranslations } from "@/lib/i18n/context";

/**
 * v1.17.1 — the up-affordance for a hub child editor.
 *
 * The four Layout personalization editors (dashboard / insights /
 * medications / mood) are reached through the "Layout & Personalization"
 * hub (or a page-header cog), and the left rail highlights the hub while
 * the body shows the child. The return path existed only implicitly (tap
 * the highlighted rail entry); this is the explicit "← back to hub" link
 * at the top of the child, so the hub → child → hub loop reads clearly,
 * especially on mobile where the rail collapses to a chip strip. It is the
 * shared `BackLink`, with its 44 px under a finger.
 */
export function SettingsHubBackLink({
  href,
  labelKey,
}: {
  href: string;
  labelKey: string;
}) {
  const { t } = useTranslations();
  return (
    <BackLink
      href={href}
      label={t(labelKey)}
      dataSlot="settings-hub-back-link"
    />
  );
}
