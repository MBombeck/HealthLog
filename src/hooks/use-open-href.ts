"use client";

import { useCallback } from "react";

import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { webHref } from "@/lib/links/hrefs";
import { isRecordHrefOpen } from "@/lib/navigation/shared-record";

/**
 * The link a surface may draw in the record on screen: the href itself, or
 * null when the page behind it is not part of what was shared. In one's own
 * record every href is drawn.
 *
 * Server answers name the same pages for every reader, so whoever draws the
 * link asks here instead of offering a page that only says it is closed. A
 * path in its older wire spelling is asked about as the page it opens.
 */
export function useOpenHref(): (
  href: string | null | undefined,
) => string | null {
  const { inSharedRecord, recordKind, level, sections } =
    useRecordCapabilities();
  return useCallback(
    (href) =>
      href &&
      isRecordHrefOpen(webHref(href), {
        inSharedRecord,
        recordKind,
        level,
        sections,
      })
        ? href
        : null,
    [inSharedRecord, recordKind, level, sections],
  );
}
