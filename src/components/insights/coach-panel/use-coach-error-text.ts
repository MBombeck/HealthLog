"use client";

import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { useTranslations } from "@/lib/i18n/context";

import { coachErrorSentence } from "@/lib/ai/coach/error-sentence";

/** The sentence for a Coach or document chat error code. */
export function useCoachErrorText(): (code: string) => string {
  const { t } = useTranslations();
  const { recordKind } = useRecordCapabilities();
  return (code) => coachErrorSentence(t, code, recordKind === "managed");
}
