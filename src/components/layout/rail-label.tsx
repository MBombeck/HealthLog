"use client";

/**
 * The text half of a side panel that folds down to its icons.
 *
 * A panel that slides keeps its content where it is and lets its edge pass
 * over it (`PANEL_SLIDE`, shell-metrics.ts). For the rail that means: an icon
 * has one place, open or folded, and only the words beside it come and go.
 * They stay mounted on one line and fade out in the first third of the slide,
 * before the edge reaches them. Taking them out of the tree instead re-centred
 * every icon in the still open rail and dragged it back with the closing edge.
 */
import { useState } from "react";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** Words that show while the panel is open. Never wraps. */
export function RailLabel({
  collapsed,
  className,
  children,
}: {
  collapsed: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      data-slot="rail-label"
      className={cn(
        "min-w-0 flex-1 overflow-hidden whitespace-nowrap transition-opacity motion-reduce:transition-none",
        // Folding, the edge clips the words; an ellipsis would run along it.
        collapsed ? "opacity-0 duration-75" : "text-ellipsis duration-150",
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * The tooltip that names an icon while the panel is folded. The wrapper is
 * there in both states, so folding never remounts the control under it.
 */
export function RailTip({
  collapsed,
  label,
  children,
}: {
  collapsed: boolean;
  label: string;
  children: React.ReactElement;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip open={collapsed && open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
