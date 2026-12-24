"use client";

import { SettingsLinkRowsCard } from "@/components/settings/_link-rows-card";
import { useCoachPlans } from "@/hooks/use-coach-plans";
import { useTranslations } from "@/lib/i18n/context";

/**
 * The way to the Coach's stored plans from Settings.
 *
 * Plans are the person's own record: `/coach/plans` stays reachable and turns
 * read-only while the Coach is unavailable, but with the Coach off nothing in
 * the navigation leads there any more. This card is that way in: one link
 * row named after the plans. It renders
 * only when plans exist, so a person who never agreed a plan sees nothing.
 * Reads the same `?scope=all` slot the plans page reads, so the count and the
 * page cannot disagree.
 */
export function CoachPlansMemoryCard({
  isAuthenticated,
}: {
  isAuthenticated: boolean;
}) {
  const { t } = useTranslations();
  const query = useCoachPlans({
    filter: { scope: "all" },
    enabled: isAuthenticated,
  });
  // After a failed read the row stays: the page behind it shows the error.
  if (!query.isError && !query.data?.length) return null;

  return (
    <SettingsLinkRowsCard
      data-testid="settings-coach-plans-card"
      links={[
        {
          href: "/coach/plans",
          label: t("settings.ai.coachPlans.title"),
          slot: "settings-coach-plans-open",
        },
      ]}
    />
  );
}
