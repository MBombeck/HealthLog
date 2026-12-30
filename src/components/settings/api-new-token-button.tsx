"use client";

/**
 * "New token" in the API & tokens page header. Kept apart from the section so
 * the settings shell can place it without loading the section's code: it
 * only writes `?new-token=1`, which the section reads to open its sheet.
 */

import { PageAddButton } from "@/components/ui/page-customize";
import { useTranslations } from "@/lib/i18n/context";
import { writeUrlState } from "@/lib/url-state";

export const NEW_TOKEN_PARAM = "new-token";

export function openNewToken(open: boolean) {
  writeUrlState((params) => {
    if (open) params.set(NEW_TOKEN_PARAM, "1");
    else params.delete(NEW_TOKEN_PARAM);
  });
}

export function ApiNewTokenButton() {
  const { t } = useTranslations();
  return (
    <PageAddButton
      onClick={() => openNewToken(true)}
      data-testid="api-new-token"
    >
      {t("settings.tokenList.newToken")}
    </PageAddButton>
  );
}
