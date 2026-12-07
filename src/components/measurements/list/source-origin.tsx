"use client";

import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useTranslations } from "@/lib/i18n/context";

import {
  formatMeasurementSource,
  measurementOriginDetail,
  measurementSourceWithOrigin,
  sourceBadgeClass,
  type Measurement,
} from "./list-model";

/**
 * Where a reading came from. A relayed reading names its origin ("Apple
 * Health, iPhone") in a tooltip and in the accessible name rather than on a
 * second line, so every row keeps the same height. With an origin the source
 * is a button: hover and focus show the tooltip, and a tap opens it, since
 * a touch screen has no hover. It asks nothing of the row, so it answers for
 * a reading nobody may edit (a delegate's view, a day total) as well.
 *
 * `chip` is the table's badge, `text` the phone row's meta word. The list
 * around it provides the one `TooltipProvider`.
 */
export function SourceOrigin({
  m,
  variant,
}: {
  m: Measurement;
  variant: "chip" | "text";
}) {
  const { t } = useTranslations();
  const [open, setOpen] = useState(false);
  const label = formatMeasurementSource(m.source, t);
  const full = measurementSourceWithOrigin(m, t);

  if (!full) {
    return variant === "chip" ? (
      <Badge
        variant="outline"
        data-testid="measurement-source-badge"
        className={`text-xs ${sourceBadgeClass(m.source)}`.trim()}
      >
        {label}
      </Badge>
    ) : (
      label
    );
  }

  const trigger = (
    <button
      type="button"
      data-slot="measurement-source-origin"
      data-testid={variant === "chip" ? "measurement-source-badge" : undefined}
      onClick={(event) => {
        // Prevented, so the tooltip's own click handler (which closes it)
        // stands back. A tap opens and never toggles: on a touch screen
        // the focus that comes with the tap has already opened it, and a
        // toggle would shut it again. Blur, Escape or a tap elsewhere close.
        event.preventDefault();
        setOpen(true);
      }}
      className={
        variant === "chip"
          ? undefined
          : // The word is 16 px high; the `after` gives the finger the row's
            // height without moving anything.
            "focus-visible:ring-ring/50 decoration-muted-foreground/60 relative rounded-sm underline decoration-dotted underline-offset-2 after:absolute after:inset-x-0 after:-inset-y-3.5 after:content-[''] focus-visible:ring-2 focus-visible:outline-none"
      }
    >
      {label}
      <span className="sr-only">, {measurementOriginDetail(m, t)}</span>
    </button>
  );

  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        {variant === "chip" ? (
          <Badge
            asChild
            variant="outline"
            className={`focus-visible:ring-ring/50 cursor-default text-xs focus-visible:ring-2 focus-visible:outline-none ${sourceBadgeClass(m.source)}`.trim()}
          >
            {trigger}
          </Badge>
        ) : (
          trigger
        )}
      </TooltipTrigger>
      <TooltipContent>{full}</TooltipContent>
    </Tooltip>
  );
}
