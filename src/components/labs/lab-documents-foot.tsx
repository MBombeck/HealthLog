"use client";

import { PageFoot } from "@/components/layout/page-foot";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";
import { LAB_DOCUMENTS_HREF } from "@/lib/links/hrefs";

/**
 * The way into the report documents behind the lab values: the vault
 * filtered to lab results. There is no per-value document relation, so it
 * is one link, and as a secondary destination it sits at the foot of the
 * page, under the values. Only while the documents module is on.
 */
export function LabDocumentsFoot({ slot }: { slot: string }) {
  const { user } = useAuth();
  const { t } = useTranslations();
  if (!user?.modules?.inboundDocuments) return null;
  return (
    <PageFoot
      links={[
        {
          href: LAB_DOCUMENTS_HREF,
          label: t("labs.documentsLink"),
          slot,
        },
      ]}
    />
  );
}
