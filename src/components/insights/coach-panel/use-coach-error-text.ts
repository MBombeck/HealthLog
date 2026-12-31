"use client";

import {
  useRecordCapabilities,
  type RecordCapabilities,
} from "@/hooks/use-record-capabilities";
import { useTranslations } from "@/lib/i18n/context";
import { translateOrNull } from "@/lib/i18n/translate-code";
import { MANAGED_COACH_PAGE, MODULE_SWITCH_PAGES } from "@/lib/modules/groups";

import { errorCodeToI18nKey } from "./coach-error-key";

/** The title key of the Settings page with the Coach's switch. */
export function coachSwitchPageKey(
  recordKind: RecordCapabilities["recordKind"],
): string {
  return (
    recordKind === "managed" ? MANAGED_COACH_PAGE : MODULE_SWITCH_PAGES.coach
  ).titleKey;
}

/**
 * The sentence for a Coach error code. A code without one reads as the generic
 * provider error, so raw `coach.http.503` text never reaches the person.
 */
export function useCoachErrorText(): (code: string) => string {
  const { t } = useTranslations();
  const { recordKind } = useRecordCapabilities();
  return (code) =>
    translateOrNull(t, errorCodeToI18nKey(code), {
      page: t(coachSwitchPageKey(recordKind)),
    }) ?? t("insights.coach.errorProvider");
}
