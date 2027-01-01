import { resolveIntlLocale } from "@/lib/format-locale";

import type { Locale } from "./config";

/** The text with its first letter as a capital of its language: "iki" is "İki". */
export function capitalise(text: string, locale: Locale): string {
  return (
    text.charAt(0).toLocaleUpperCase(resolveIntlLocale(locale)) + text.slice(1)
  );
}
