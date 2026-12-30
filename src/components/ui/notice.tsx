import * as React from "react";
import type { LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * `<Notice>`: the one box for something the reader should know before they go
 * on, inside a card, a sheet or a form. Icon on the left, a short title, the
 * text under it, at most one action at the right.
 *
 * The tone colours the left edge, the wash and the icon; the words stay in the
 * foreground colour, because a caution nobody can read is not one (UI
 * standards section 3). `busy` turns the icon, for a run that is under way.
 *
 * Not for a failed form (that is a plain `role="alert"` line), a failed read
 * (`QueryErrorCard` / `QueryErrorRow`) or a strip across the shell (the
 * offline, second-factor and shared-record banners).
 * Guard: `one-block-per-job-guard.test.ts`.
 */
export type NoticeTone =
  "info" | "warning" | "success" | "destructive" | "primary" | "neutral";

const TONE_SURFACE: Record<NoticeTone, string> = {
  info: "border-info/40 bg-info/10",
  warning: "border-warning/40 bg-warning/10",
  success: "border-success/40 bg-success/10",
  destructive: "border-destructive/40 bg-destructive/10",
  primary: "border-primary/40 bg-primary/10",
  neutral: "border-border bg-muted/30",
};

const TONE_ICON: Record<NoticeTone, string> = {
  info: "text-info",
  warning: "text-warning",
  success: "text-success",
  destructive: "text-destructive",
  primary: "text-primary",
  neutral: "text-muted-foreground",
};

export function Notice({
  icon: Icon,
  tone = "info",
  title,
  action,
  busy = false,
  children,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "title"> & {
  /** Left out only where the text brings its own mark (an outcome line). */
  icon?: LucideIcon;
  tone?: NoticeTone;
  title?: React.ReactNode;
  /** One control at the right, usually "Dismiss". */
  action?: React.ReactNode;
  busy?: boolean;
}) {
  return (
    <div
      className={cn(
        "text-foreground flex items-start gap-2 rounded-md border-l-4 p-3 text-sm",
        TONE_SURFACE[tone],
        className,
      )}
      {...props}
    >
      {Icon ? (
        <Icon
          className={cn(
            "mt-0.5 size-4 shrink-0",
            TONE_ICON[tone],
            busy && "animate-spin motion-reduce:animate-none",
          )}
          aria-hidden="true"
        />
      ) : null}
      <div className="min-w-0 flex-1 space-y-1">
        {title ? <p className="font-medium">{title}</p> : null}
        {children}
      </div>
      {action}
    </div>
  );
}
