"use client";

import { Loader2 } from "lucide-react";

import { useTranslations } from "@/lib/i18n/context";

/**
 * What stands in for a sheet while its code is on the way: the dimmed page
 * and, on a phone, the sheet's edge. It waits a moment before it shows, so a
 * normal connection never sees it, and it takes no taps, so the page under it
 * stays usable.
 */
export function SheetLoading() {
  const { t } = useTranslations();
  return (
    <div
      role="status"
      data-slot="sheet-loading"
      className="animate-in fade-in-0 fill-mode-backwards pointer-events-none fixed inset-0 z-50 flex flex-col justify-end bg-black/50 delay-200"
    >
      <span className="sr-only">{t("common.loading")}</span>
      <div className="bg-background flex h-40 items-center justify-center rounded-t-2xl md:hidden">
        <Loader2
          className="text-muted-foreground size-5 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
      </div>
    </div>
  );
}
