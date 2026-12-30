"use client";

import { Button } from "@/components/ui/button";
import { useAccountSwitch } from "@/hooks/use-account-switch";
import { useTranslations } from "@/lib/i18n/context";

/** Switch into a record this account may open: a shared one or a profile. */
export function OpenRecordButton({ accountId }: { accountId: string }) {
  const { t } = useTranslations();
  const switchAccount = useAccountSwitch();
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      data-slot="grant-open"
      data-account-id={accountId}
      disabled={switchAccount.isPending}
      onClick={() => switchAccount.mutate(accountId)}
    >
      {t("recordSharing.received.open")}
    </Button>
  );
}
