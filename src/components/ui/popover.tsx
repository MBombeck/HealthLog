"use client";

import * as React from "react";
import { Popover as PopoverPrimitive } from "radix-ui";

import { windowEdgePadding } from "@/lib/ui/window-edge-padding";
import { cn } from "@/lib/utils";

/**
 * Popover primitive — Radix `Popover` wrapped with the same Dracula
 * surface tokens the rest of the shadcn primitives use.
 *
 * v1.4.27 — introduced so the Coach composer hint can swap off
 * the `<Tooltip>` primitive. Radix tooltips never tap-toggle reliably
 * on touch surfaces; popovers do. The mouse-hover preview that the
 * tooltip used to provide on desktop is dropped intentionally —
 * tap-to-open is the same gesture on every device.
 */
function Popover({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />;
}

function PopoverTrigger({
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />;
}

function PopoverSurface({
  className,
  align = "center",
  sideOffset = 4,
  children,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Content
      data-slot="popover-content"
      align={align}
      sideOffset={sideOffset}
      collisionPadding={windowEdgePadding()}
      className={cn(
        // Taller than the screen, it scrolls. The cap is never below half
        // the safe window less the trigger, which the roomier side always has:
        // capped at the room of the side it opened on, a calendar fitted
        // there by being cut and never moved to the side that holds it.
        "bg-popover text-popover-foreground border-border animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 max-h-[max(var(--radix-popover-content-available-height),calc(50dvh-2.25rem-(var(--safe-area-top)+var(--safe-area-bottom))/2))] max-w-xs origin-(--radix-popover-content-transform-origin) overflow-y-auto rounded-md border p-3 text-xs shadow-md outline-none",
        className,
      )}
      {...props}
    >
      {children}
    </PopoverPrimitive.Content>
  );
}

/** The surface is its own component so the edges are read only when it opens. */
function PopoverContent(
  props: React.ComponentProps<typeof PopoverPrimitive.Content>,
) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverSurface {...props} />
    </PopoverPrimitive.Portal>
  );
}

export { Popover, PopoverTrigger, PopoverContent };
