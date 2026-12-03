import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";

import { cn } from "@/lib/utils";

/**
 * v1.4.33 — loading-state convention.
 *
 * Callers driving a transient loading state on a button must SWAP the
 * leading icon for `<Loader2 />` rather than APPENDING the spinner
 * next to the existing icon. The legacy `{loading && <Loader2/>}<Icon/>`
 * pattern grew the button by ~24 px during the request, which produced
 * the 0.186 CLS hit flagged on the v1.4.33 Lighthouse run. The
 * spinner and the icon are both 16 px (`h-4 w-4`); swapping keeps the
 * intrinsic button width stable.
 *
 *   ```tsx
 *   <Button disabled={loading} aria-busy={loading || undefined}>
 *     {loading ? (
 *       <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
 *     ) : (
 *       <Icon className="h-4 w-4" />
 *     )}
 *     {label}
 *   </Button>
 *   ```
 *
 * Also: pass `aria-busy={loading || undefined}` so screen readers
 * announce the in-flight state.
 */
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-all disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        // Disabled keeps its label readable in both themes: a token pair
        // rather than half opacity (white on a washed violet, ~2:1 light).
        default:
          "bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-primary-disabled disabled:text-primary-disabled-foreground disabled:opacity-100",
        destructive:
          "bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/60",
        outline:
          "border bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80",
        ghost:
          "hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50",
        // The pair's two quiet looks, chosen through `actionPairButton`
        // (UI standards §15), never by hand. `neutral` is a secondary: the
        // fill token with the meta ink at regular weight. `tonal` is a
        // compact pair's primary: `--primary-tonal` (ink at 22 % over the
        // card) with the foreground ink, semibold. Both filled, unframed.
        neutral:
          "bg-muted text-muted-foreground font-normal hover:bg-muted/70 hover:text-foreground",
        tonal:
          "bg-primary-tonal text-foreground font-semibold hover:bg-primary-tonal/80",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        // The two control tiers (UI standards §12): `default`, `sm` and `icon`
        // are the standard tier, 36 px on a desktop (`desk:`); `compact` and
        // `icon-sm` are the 32 px compact tier. A finger and a window under
        // 640 px get 44 px. Variables (`--control-h`, `--control-h-sm`) rather
        // than `desk:` classes, so the few call sites that set a height on
        // purpose still win.
        default:
          "h-(--control-h) px-4 py-2 has-[>svg]:px-3 max-sm:min-h-11 pointer-coarse:min-h-11",
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-(--control-h-sm) rounded-md gap-1.5 px-3 has-[>svg]:px-2.5 max-sm:min-h-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11",
        lg: "h-11 rounded-md px-6 has-[>svg]:px-4",
        // A 32 px face with a 44 px target: the target grows 6 px above and
        // below through `::before`, so a row of these stays compact and still
        // meets 44 px under a finger. No `pointer-coarse:min-h-11`: that would
        // grow the face itself back to 44 px on a touch screen.
        compact:
          "relative h-8 gap-1 rounded-md px-1.5 text-xs before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-['']",
        icon: "size-(--control-h) max-sm:min-h-11 max-sm:min-w-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm":
          "size-8 max-sm:min-h-11 max-sm:min-w-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11",
        "icon-lg": "size-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
