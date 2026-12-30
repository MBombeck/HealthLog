"use client";

import { Loader2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { useMounted } from "@/hooks/use-mounted";
import { useTranslations } from "@/lib/i18n/context";

/** The second tap of a double tap is not a tap on the backdrop. */
const TAP_GRACE_MS = 600;

/**
 * What stands in for a sheet while its code is on the way: the dimmed page
 * and, on a phone, the sheet's edge. It waits a moment before it shows, so a
 * normal connection never sees it. Like the sheet it stands for it covers the
 * bar, and Escape, Back or a tap on it takes the request back.
 *
 * It hangs on the body, because an open sheet or dialog it is asked for from
 * would clip it. That surface stays open: the key is caught before it.
 */
export function SheetLoading({
  onCancel,
  ownsUrl = false,
}: {
  onCancel: () => void;
  /** The surface is a history entry (`?day=`), so Back closes it already. */
  ownsUrl?: boolean;
}) {
  const { t } = useTranslations();
  const mounted = useMounted();
  const since = useRef(0);
  const cancel = useRef(onCancel);
  useEffect(() => {
    cancel.current = onCancel;
  });
  useEffect(() => {
    since.current = performance.now();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      cancel.current();
    };
    const onBack = () => cancel.current();
    // On the window and in capture: a dialog listens the same way on the
    // document, and would close itself first.
    window.addEventListener("keydown", onKey, true);
    if (!ownsUrl) window.addEventListener("popstate", onBack);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("popstate", onBack);
    };
  }, [ownsUrl]);
  if (!mounted) return null;
  return createPortal(
    <div
      data-slot="sheet-loading"
      // An open dialog turns the body's pointer events off.
      className="animate-in fade-in-0 fill-mode-backwards pointer-events-auto fixed inset-0 z-50 flex flex-col justify-end bg-black/50 delay-200"
    >
      <span role="status" className="sr-only">
        {t("common.loading")}
      </span>
      <button
        type="button"
        aria-label={t("common.cancel")}
        className="focus-visible:ring-ring/50 absolute inset-0 cursor-default outline-none focus-visible:ring-[3px] focus-visible:ring-inset"
        // Focus stays on the control that asked for the sheet.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (performance.now() - since.current > TAP_GRACE_MS) onCancel();
        }}
      />
      <div className="bg-background pointer-events-none relative flex h-40 items-center justify-center rounded-t-2xl md:hidden">
        <Loader2
          className="text-muted-foreground size-5 animate-spin motion-reduce:animate-none"
          aria-hidden="true"
        />
      </div>
    </div>,
    document.body,
  );
}
