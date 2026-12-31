"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

import { InlineAction } from "@/components/ui/inline-action";
import { useOpenHref } from "@/hooks/use-open-href";
import { useTranslations } from "@/lib/i18n/context";
import { relationsHref } from "@/lib/links/hrefs";

/**
 * From the few relations of one value to all of them, in the card's header.
 * Absent inside a shared record that does not open that page.
 */
export function RelationsLink() {
  const { t } = useTranslations();
  const pathname = usePathname();
  const href = useOpenHref()(relationsHref(pathname));
  if (!href) return null;
  return (
    <InlineAction asChild tone="muted" className="whitespace-nowrap">
      <Link href={href} data-slot="relations-link">
        {t("dashboard.recentWorkouts.viewAll")}
      </Link>
    </InlineAction>
  );
}
