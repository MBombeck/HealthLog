"use client";

import type * as React from "react";

import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { getNumberFormat } from "@/lib/intl/formatter-cache";
import { resolveIntlLocale } from "@/lib/format-locale";
import { cn } from "@/lib/utils";

/** From this share of the limit on, the counter names the limit too. */
const NEAR_LIMIT = 0.8;

/**
 * The character count under a text field. It names the limit only once the
 * text comes near it, and then rounded ("13 of 16M characters"): a field of
 * sixteen million characters read "570 / 16777216 characters", a number
 * nobody reads and nobody is near. The line is always there, so the field
 * does not move when the limit appears.
 */
export function CharCount({
  used,
  max,
  className,
  ...props
}: React.ComponentProps<"p"> & { used: number; max: number }) {
  const { t, locale } = useTranslations();
  const fmt = useFormatters();
  const near = used >= max * NEAR_LIMIT;
  const count = fmt.integer(used);
  return (
    <p
      className={cn(
        "text-muted-foreground text-right text-xs tabular-nums",
        className,
      )}
      data-near-limit={near ? "true" : undefined}
      {...props}
    >
      {near
        ? t("common.charCountOf", {
            used: count,
            max: getNumberFormat(resolveIntlLocale(locale), {
              notation: "compact",
              maximumFractionDigits: 1,
            }).format(max),
          })
        : t("common.charCount", { used: count })}
    </p>
  );
}
