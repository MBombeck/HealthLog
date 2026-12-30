"use client";

import { useContext, useMemo, type ReactNode } from "react";

import { I18nContext } from "@/lib/i18n/context";
import { doseTranslator } from "@/lib/medications/dose-state/terms";

/**
 * Everything inside speaks of one medication: `useTranslations()` below words
 * its doses with the verb of the delivery form ("Apply" for a cream, "Take"
 * for the rest), so no part has to know the form itself.
 */
export function DoseWords({
  deliveryForm,
  children,
}: {
  deliveryForm: string | null | undefined;
  children: ReactNode;
}) {
  const context = useContext(I18nContext);
  const worded = useMemo(
    () => context && { ...context, t: doseTranslator(context.t, deliveryForm) },
    [context, deliveryForm],
  );
  return <I18nContext.Provider value={worded}>{children}</I18nContext.Provider>;
}
