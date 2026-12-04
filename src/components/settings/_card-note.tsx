import * as React from "react";

import { Hint } from "@/components/ui/hint";
import { cn } from "@/lib/utils";

/**
 * The one line a settings card may carry about itself: a consequence its
 * rows do not show (nothing is sent, something stays recorded, values reach
 * the lock screen). It stands once under the card, on the card's text
 * column, muted and small, and may end in the page's one documentation link.
 *
 * It is a `Hint`, so the call site names why the line has to stand
 * (`reason`), and the per-route explainer budget counts it. `slot` names the
 * line for tests; further props go to the same element.
 *
 * `SettingsCardWithNote` keeps the line close to its card (8 px) inside a
 * stack that separates cards by 16 px.
 */
export function SettingsCardNote({
  reason,
  slot,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"span">, "slot"> & {
  reason: React.ComponentProps<typeof Hint>["reason"];
  slot: string;
}) {
  return (
    <Hint
      reason={reason}
      // One pixel in from the card's border, so the line starts on the
      // card's text column.
      className={cn("mx-px px-4 text-xs md:px-6", className)}
    >
      <span data-slot={slot} {...props}>
        {children}
      </span>
    </Hint>
  );
}

export function SettingsCardWithNote({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return <div className={cn("space-y-2", className)} {...props} />;
}

/**
 * The transient line a card of rows shows after a write (saved, failed): the
 * card's inset, one line, under the rows.
 */
export const CARD_STATUS_LINE = "px-4 py-2 text-sm md:px-6";

/** The frame of a flush card's footer: a hairline above, the card's inset. */
export const CARD_FOOT = "border-border/70 border-t px-4 py-3 md:px-6";
