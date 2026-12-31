import * as React from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * A line that opens to show more: "What the relay sees", "Included data",
 * "Skipped rows". One look for all of them: the label on the left, a chevron
 * on the right that turns when open, a 44 px row on a phone.
 *
 * It is the browser's own `<details>`, so it opens without script, is found
 * by the page search and announces its state. What it replaces is the bare
 * `<details>` with the browser's triangle, which sat beside four dozen
 * chevron rows built from a ghost button and looked like a different app.
 *
 * `framed` draws a border around the row and its content, for a disclosure
 * that stands on its own in a card body. Without it the row sits flush in
 * whatever holds it.
 *
 * `row` makes it one of the rows of a settings card (`SettingRows`): the 56 px
 * height, the icon and the inset of a `SettingRow`. `value` is muted: under
 * the name on a phone, where it wraps, and on the right from `sm` on, where
 * it is cut short when the row runs out. It is gone while the row is open.
 * What it opens are rows as well, set in under the name.
 */
export function Disclosure({
  summary,
  framed = false,
  row = false,
  icon: Icon,
  value,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"details">, "children"> & {
  summary: React.ReactNode;
  framed?: boolean;
  row?: boolean;
  icon?: LucideIcon;
  value?: React.ReactNode;
  children: React.ReactNode;
}) {
  if (row) {
    return (
      <details
        data-slot="disclosure"
        className={cn("group/disclosure", className)}
        {...props}
      >
        <summary className="focus-visible:ring-ring/50 hover:bg-muted/40 flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-2 text-sm transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-inset md:px-6 [&::-webkit-details-marker]:hidden">
          {Icon ? (
            <Icon
              aria-hidden="true"
              className="text-muted-foreground size-5 shrink-0"
            />
          ) : null}
          <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-3">
            <span className="font-medium sm:shrink-0">{summary}</span>
            {value ? (
              <span
                data-slot="disclosure-value"
                className="text-muted-foreground min-w-0 text-xs group-open/disclosure:hidden sm:flex-1 sm:truncate sm:text-right sm:text-sm"
              >
                {value}
              </span>
            ) : null}
          </span>
          <ChevronDown
            aria-hidden="true"
            className="text-muted-foreground size-4 shrink-0 transition-transform group-open/disclosure:rotate-180 motion-reduce:transition-none"
          />
        </summary>
        <div className="divide-border/70 border-border/70 divide-y border-t pl-12 md:pl-14 [&_[data-setting-row]]:pl-0 md:[&_[data-setting-row]]:pl-0">
          {children}
        </div>
      </details>
    );
  }
  return (
    <details
      data-slot="disclosure"
      className={cn(
        "group/disclosure",
        framed && "border-border rounded-md border px-3",
        className,
      )}
      {...props}
    >
      <summary className="focus-visible:ring-ring/50 flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-md text-sm font-medium outline-none focus-visible:ring-[3px] sm:min-h-9 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">{summary}</span>
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 transition-transform group-open/disclosure:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className={cn("space-y-2 text-sm", framed ? "pb-3" : "pt-1")}>
        {children}
      </div>
    </details>
  );
}
