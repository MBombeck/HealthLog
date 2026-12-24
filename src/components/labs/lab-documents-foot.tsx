"use client";

import { PageFoot, type PageFootLink } from "@/components/layout/page-foot";
import { useAuth } from "@/hooks/use-auth";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { useDocumentUsage } from "@/components/documents/vault/use-document-usage";
import { useTranslations } from "@/lib/i18n/context";
import { LAB_DOCUMENTS_HREF } from "@/lib/links/hrefs";
import { healthCardHref } from "@/lib/links/pages";

/**
 * The way into the report documents behind the lab values: the vault
 * filtered to lab results. There is no per-value document relation, so it
 * is one link, and as a secondary destination it sits at the foot of the
 * page, under the values. Only while the documents module is on and a lab
 * report is filed: a link to an empty list is not offered.
 */
export function LabDocumentsFoot({
  slot,
  healthCard = false,
}: {
  slot: string;
  /** #1437: also offer the SMART Health Card page, to the owner only. */
  healthCard?: boolean;
}) {
  const { user } = useAuth();
  const { t } = useTranslations();
  const { inSharedRecord } = useRecordCapabilities();
  const documentsOn = user?.modules?.inboundDocuments === true;
  const usage = useDocumentUsage(documentsOn);
  const links: PageFootLink[] = [
    // A failed count hides nothing: the link stays when the answer is an error.
    ...(documentsOn && (usage.isError || (usage.data?.labResultCount ?? 0) > 0)
      ? [{ href: LAB_DOCUMENTS_HREF, label: t("labs.documentsLink"), slot }]
      : []),
    ...(healthCard && !inSharedRecord
      ? [
          {
            href: healthCardHref("labs"),
            label: t("healthCard.footLink"),
            slot: "labs-health-card-link",
          },
        ]
      : []),
  ];
  return <PageFoot links={links} />;
}
