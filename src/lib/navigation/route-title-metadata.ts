import type { Metadata } from "next";

import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { getServerTranslator } from "@/lib/i18n/server-translator";

import { formatDocumentTitle } from "./document-title";

/**
 * The metadata title of a page outside the app shell's navigation (sign-in,
 * an interstitial, a record page no destination claims): the i18n name its
 * own heading renders, in the request's language. See `route-title.ts`.
 */
export async function routeTitleMetadata(key: string): Promise<Metadata> {
  const { t } = getServerTranslator(await resolveServerLocale());
  return { title: formatDocumentTitle(t(key)) };
}
