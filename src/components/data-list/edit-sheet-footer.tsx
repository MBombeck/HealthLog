"use client";

import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n/context";

/**
 * Cancel and Save of a list's edit sheet, for its sticky `footer`: Save stays
 * in reach while a note in the body grows. Save submits the body's form
 * through the HTML `form` attribute.
 */
export function EditSheetFooter({
  formId,
  pending,
  onCancel,
}: {
  formId: string;
  pending: boolean;
  onCancel: () => void;
}) {
  const { t } = useTranslations();
  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={onCancel}
        disabled={pending}
      >
        {t("common.cancel")}
      </Button>
      <Button type="submit" form={formId} disabled={pending}>
        {pending ? (
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
        ) : null}
        {t("common.save")}
      </Button>
    </>
  );
}
