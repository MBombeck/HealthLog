"use client";

import { useTranslations } from "@/lib/i18n/context";

/**
 * The one way a form marks a field as optional: a muted "(optional)" after
 * the label, in the reader's language. Reach it through `Label optional` or
 * `FieldGroup optional`; a label string does not carry the word itself
 * (`text-format-guard.test.ts` counts the ones that still do).
 */
export function OptionalMark() {
  const { t } = useTranslations();
  return (
    <span
      data-slot="optional-mark"
      className="text-muted-foreground ml-1 font-normal"
    >
      {t("common.optionalMark")}
    </span>
  );
}
