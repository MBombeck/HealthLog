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
 * does not move when the limit appears. At the limit it turns destructive;
 * near it a change is announced politely. `inline` renders a span, for a counter
 * beside a label.
 */
export function CharCount({
  used,
  max,
  inline = false,
  className,
  ...props
}: React.ComponentProps<"p"> & {
  used: number;
  max: number;
  inline?: boolean;
}) {
  const { t, locale } = useTranslations();
  const fmt = useFormatters();
  const near = used >= max * NEAR_LIMIT;
  const count = fmt.integer(used);
  const Tag = inline ? "span" : "p";
  return (
    <Tag
      className={cn(
        "text-right text-xs tabular-nums",
        used >= max ? "text-destructive" : "text-muted-foreground",
        className,
      )}
      data-near-limit={near ? "true" : undefined}
      // Announced only near the limit: a live count read out on every
      // keystroke drowns the field it counts for.
      aria-live={near ? "polite" : undefined}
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
    </Tag>
  );
}
