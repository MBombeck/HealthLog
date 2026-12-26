"use client";

import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

import { returnFocus } from "./day-layer-controller";
import type { DayViewProps } from "./day-view";

export interface DaySheetProps {
  shell: "sheet" | "bottom";
  panelRef: React.RefObject<HTMLElement | null>;
  /** Focus the day's heading, now or as soon as it has loaded. */
  focusTitle: () => void;
  /** The person closed the sheet (a swipe down, Escape, the overlay). */
  onDismiss: () => void;
  render: (
    Title: DayViewProps["Title"],
    extra: Partial<DayViewProps>,
  ) => React.ReactNode;
}

/**
 * The modal frames. On a phone the bottom sheet opens at a bit over half the
 * height, so the chart stays in view above it, and grows to the full 90 dvh
 * when it is pulled up or its grip is tapped (the sheet primitive's preview
 * step). Pulled down it closes, from either height.
 */
export function DaySheet({
  shell,
  panelRef,
  focusTitle,
  onDismiss,
  render,
}: DaySheetProps) {
  const { t } = useTranslations();
  const bottom = shell === "bottom";

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
    >
      <SheetContent
        ref={panelRef as React.Ref<HTMLDivElement>}
        side={bottom ? "bottom" : "right"}
        preview={bottom ? "58dvh" : undefined}
        previewLabels={
          bottom
            ? { expand: t("day.sheetExpand"), shrink: t("day.sheetShrink") }
            : undefined
        }
        showCloseButton={false}
        data-slot="day-panel"
        data-shell={shell}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusTitle();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
        onEscapeKeyDown={(event) => {
          // A dialog opened from inside the day (the date's calendar) is
          // portaled out of the panel. For a moment after it opens, until
          // Radix has re-rendered both layers, the panel still holds the
          // Escape listener: an Escape aimed at the calendar then closed the
          // whole day. Escape from inside another dialog is never the day's.
          const owner =
            event.target instanceof Element
              ? event.target.closest('[role="dialog"]')
              : null;
          if (owner && owner !== panelRef.current) event.preventDefault();
        }}
        className={cn(
          "bg-card gap-0 p-0",
          bottom
            ? "rounded-t-2xl"
            : // Quicker than the primitive's 500 ms, which read as lag on a
              // layer opened from a tap; no slide at all under reduced motion.
              "w-105 max-w-[90vw] data-[state=closed]:duration-200 data-[state=open]:duration-300 motion-reduce:animate-none sm:max-w-105",
        )}
      >
        <SheetDescription className="sr-only">
          {t("day.description")}
        </SheetDescription>
        {render(SheetTitle, { headerClassName: bottom ? undefined : "py-3" })}
      </SheetContent>
    </Sheet>
  );
}
