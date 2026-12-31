"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";

/**
 * Focus goes back to whatever opened a modal, for every modal of the app.
 *
 * Radix returns it to the modal's own `Trigger` only. Nearly every form,
 * sheet and question here opens from state (a header button, a list row, a
 * menu item), has no trigger, and left the keyboard at the top of the page
 * when it closed.
 */

/**
 * The control a question was raised from. A menu item is gone once the
 * question stands, so its place is the menu's button.
 */
function askingControl(): HTMLElement | null {
  // A surface that is open in the server render was opened by nobody.
  if (typeof document === "undefined") return null;
  const active = document.activeElement;
  const button = active
    ?.closest('[role="menu"]')
    ?.getAttribute("aria-labelledby");
  const control = (button && document.getElementById(button)) || active;
  return control instanceof HTMLElement && control !== document.body
    ? control
    : null;
}

/**
 * The `onCloseAutoFocus` of a modal. Call it in a component that mounts with
 * the open surface: the control is read while that component first renders,
 * because the menu that asked closes in the same commit. A caller's own
 * handler runs first and keeps the last word by `event.preventDefault()`.
 */
export function useReturnFocus(onCloseAutoFocus?: (event: Event) => void) {
  const [asking] = React.useState(askingControl);
  return (event: Event) => {
    onCloseAutoFocus?.(event);
    if (event.defaultPrevented || !asking?.isConnected) return;
    event.preventDefault();
    asking.focus({ preventScroll: true });
  };
}

/** Radix's dialog content, which `Dialog` and every `Sheet` share. */
export function ModalContent({
  onCloseAutoFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) {
  const returnFocus = useReturnFocus(onCloseAutoFocus);
  return <DialogPrimitive.Content {...props} onCloseAutoFocus={returnFocus} />;
}
