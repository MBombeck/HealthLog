"use client";

import { useCallback } from "react";

import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { formatInstant } from "@/lib/i18n/relative-time";

/**
 * A past instant standing on its own in a row or a cell: "Today, 07:12",
 * "Yesterday, 18:40", or the date with its time. Inside a sentence use
 * `formatInstant`, which keeps the word lower-case.
 */
export function useInstant(): (iso: Date | string) => string {
  const { t, locale } = useTranslations();
  const fmt = useFormatters();
  return useCallback(
    (iso) => {
      const text = formatInstant(iso, t, fmt);
      return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
    },
    [t, fmt, locale],
  );
}
