"use client";

import * as React from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/utils";

/**
 * The one shape of a dialog's or a sheet's actions: at most two buttons, the
 * secondary left of the primary, both as wide as the wider of the two, at the
 * right edge; on a phone the pair takes the whole row in two halves. Anything
 * beyond the two goes into an `ActionMenu` (the "⋯", in `action-menu.tsx`).
 * Inside a `ResponsiveSheet` the menu stands in the sheet's header beside
 * the close button (`ActionMenuSlot`), so a sheet's footer holds exactly the
 * pair; in a plain dialog it stands at the left edge of the row.
 *
 * `DialogFooter`, `SheetFooter` (and so every `ResponsiveSheet` footer) and
 * `AlertDialogFooter` lay their children out through this, so a call site
 * passes its buttons and nothing else. A footer that portals its buttons in
 * from the form (a lone host `<div>` as the only child) gets the whole row,
 * and the form renders its own `ActionPair` into it; so does a footer whose
 * only child is an `ActionPair` of its own.
 *
 * Labels are written to fit half a phone row. Should one not (a long locale
 * on a narrow phone), the two buttons stack, each the full width, the
 * primary last: a last resort, measured rather than guessed from a
 * breakpoint. A stacked label still wider than the row wraps in its button, a
 * single word too wide for it (large text) breaks.
 * The row owns the buttons' height: 44 px on a phone, 36 px on a desktop
 * (`desk:`, the standard control tier), the button's own size between the two. A
 * `compact` pair keeps the 32 px compact tier. Guard: `action-pair-guard.test.ts` (two
 * buttons per footer).
 */
function ActionPair({
  className,
  pairClassName,
  variant = "footer",
  children,
  ...props
}: React.ComponentProps<"div"> & {
  /** `footer` for a view's actions, `compact` for a list row's own pair. */
  variant?: ActionPairVariant;
  /**
   * Width rules of the pair itself, for a surface that lines several pairs
   * up in one column (the start page's asks give every button one width).
   */
  pairClassName?: string;
}) {
  const items = flatten(children);
  const menus = items.filter(isActionMenu);
  const actions = items.filter((item) => !isActionMenu(item));

  const menuSlot = React.useContext(MenuSlotContext);
  const rowRef = React.useRef<HTMLDivElement>(null);
  const pairRef = React.useRef<HTMLDivElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);

  // Toggled on the element itself, not through state: a measurement that
  // re-rendered the footer would measure again and could flip forever.
  React.useLayoutEffect(() => {
    const row = rowRef.current;
    const pair = pairRef.current;
    if (!row || !pair || variant === "compact") return;
    const fit = () => {
      pair.dataset.stacked = "false";
      const menu = menuRef.current;
      const gap = 8;
      const room = row.clientWidth - (menu ? menu.offsetWidth + gap : 0);
      // The width the pair would take for itself: twice its wider button,
      // label and padding. Not the buttons' own overflow: a centred label
      // runs over the padding on both sides before a button reports any.
      pair.style.cssText = "width: max-content; flex-shrink: 0";
      const over = pair.offsetWidth > room;
      pair.style.cssText = "";
      pair.dataset.stacked = over ? "true" : "false";
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    // The app's font can arrive after this measurement: the labels change
    // width then, the row does not.
    document.fonts?.addEventListener("loadingdone", fit);
    return () => {
      observer.disconnect();
      document.fonts?.removeEventListener("loadingdone", fit);
    };
  });

  // A footer that brings its own row (a portal host, or an `ActionPair`
  // with its own width rules) gets the whole row, not a cell of this one.
  if (
    items.length === 1 &&
    React.isValidElement(items[0]) &&
    (items[0].type === "div" || items[0].type === ActionPair)
  ) {
    return items[0];
  }

  return (
    <div
      ref={rowRef}
      data-slot="action-pair-row"
      className={cn(
        "flex w-full min-w-0 items-center gap-2 has-[[data-stacked=true]]:items-end",
        className,
      )}
      {...props}
    >
      {menus.length > 0 && menuSlot
        ? createPortal(
            <MenuInHeaderContext.Provider value={true}>
              {menus}
            </MenuInHeaderContext.Provider>,
            menuSlot,
          )
        : null}
      {menus.length > 0 && !menuSlot ? (
        <div ref={menuRef} className="flex shrink-0 items-center gap-2">
          {menus}
        </div>
      ) : null}
      <div
        ref={pairRef}
        data-slot="action-pair"
        data-variant={variant}
        className={cn(PAIR_CLASS[variant], pairClassName)}
      >
        {actions}
      </div>
    </div>
  );
}

const MenuSlotContext = React.createContext<HTMLElement | null>(null);
/** True for an `ActionMenu` rendered into a sheet's header slot. */
const MenuInHeaderContext = React.createContext(false);

/**
 * Where a surface wants its "⋯": `ResponsiveSheet` provides the element in
 * its header, and every `ActionPair` inside the sheet (its footer prop, or a
 * form portalling its own pair into the footer) renders its menu there.
 */
function ActionMenuSlot({
  slot,
  children,
}: {
  slot: HTMLElement | null;
  children: React.ReactNode;
}) {
  return (
    <MenuSlotContext.Provider value={slot}>{children}</MenuSlotContext.Provider>
  );
}

/**
 * An `ActionMenu` is told apart by a mark on the component rather than by
 * importing it: the menu lives in `action-menu.tsx` with the dropdown it
 * needs, so the footers of every dialog and sheet (which render through this
 * file) do not carry the dropdown runtime onto pages that never show a "⋯".
 */
function isActionMenu(node: React.ReactNode): boolean {
  return (
    React.isValidElement(node) &&
    typeof node.type === "function" &&
    (node.type as { actionMenu?: boolean }).actionMenu === true
  );
}

/** Children with fragments opened, holes (`false`, `null`) dropped. */
function flatten(children: React.ReactNode): React.ReactNode[] {
  return React.Children.toArray(children).flatMap((child) =>
    React.isValidElement<{ children?: React.ReactNode }>(child) &&
    child.type === React.Fragment
      ? flatten(child.props.children)
      : [child],
  );
}

/**
 * The two pair styles, and nothing else styles a pair (UI standards §15).
 * Both: the secondary a grey fill, no frame, both buttons one width.
 *
 * - `footer`: a sheet's, a dialog's, the wizard's actions; the primary is the
 *   filled `default`, the one primary of the view. A secondary passed as
 *   `outline` is drawn as the grey `neutral` here, so the call sites keep
 *   their props.
 * - `compact`: a list row's own two actions (the start page's asks); the
 *   primary `tonal`, both the `compact` size. Two equal halves of the cell it
 *   stands in, which a list sizes to its widest pair; a single action takes
 *   the right half. It never stacks: the labels are budgeted to fit.
 */
type ActionPairVariant = "footer" | "compact";

const PAIR_CLASS: Record<ActionPairVariant, string> = {
  // It may shrink: on a phone it fills the row, less the "⋯" beside it.
  // `transition-none`: `fit` toggles the layout and reads it back at once,
  // and the reduced-motion rule gives every element a 0.01 ms transition,
  // which would hand it the old width.
  footer:
    "ml-auto grid transition-none w-max min-w-0 auto-cols-fr grid-flow-col gap-2 *:w-full data-[stacked=true]:w-auto data-[stacked=true]:flex-1 data-[stacked=true]:auto-cols-auto data-[stacked=true]:grid-flow-row data-[stacked=true]:grid-cols-[minmax(0,1fr)] data-[stacked=true]:*:h-auto data-[stacked=true]:*:text-center data-[stacked=true]:*:whitespace-normal data-[stacked=true]:*:wrap-anywhere max-sm:w-full max-sm:*:min-h-11 desk:*:min-h-control *:data-[variant=outline]:border-transparent *:data-[variant=outline]:bg-muted *:data-[variant=outline]:text-muted-foreground *:data-[variant=outline]:font-normal *:data-[variant=outline]:shadow-none *:data-[variant=outline]:hover:bg-muted/70 *:data-[variant=outline]:hover:text-foreground",
  compact: "grid w-full grid-cols-[1fr_1fr] gap-2 *:w-full *:only:col-start-2",
};

/** The button props of one side of a pair, so no call site picks a look. */
function actionPairButton(
  variant: ActionPairVariant,
  side: "primary" | "secondary",
): { variant: "default" | "tonal" | "neutral"; size: "sm" | "compact" } {
  if (variant === "compact") {
    return {
      variant: side === "primary" ? "tonal" : "neutral",
      size: "compact",
    };
  }
  return { variant: side === "primary" ? "default" : "neutral", size: "sm" };
}

export { ActionMenuSlot, ActionPair, MenuInHeaderContext, actionPairButton };
