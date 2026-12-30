/**
 * The row menu and the sheet, painted open, for static renders.
 *
 * Both draw through a portal once somebody presses them, and a static render
 * has neither a press nor a portal. These stand-ins put what they were handed
 * on the page, so a test can read which acts a row offers and what an opened
 * sheet says. That a press really opens them is the browser suite's claim.
 *
 *   vi.mock("@/components/ui/row-menu", () => import("./open-overlays"));
 */
import type { ReactNode } from "react";

import type { RowMenu as RealRowMenu } from "@/components/ui/row-menu";

export function RowMenu({
  label,
  slot,
  remove,
  children,
}: React.ComponentProps<typeof RealRowMenu>) {
  return (
    <div role="menu" aria-label={label} data-testid={`${slot}-menu`}>
      {children}
      {remove ? (
        <span role="menuitem" data-testid={`${slot}-revoke`}>
          {remove.label}
        </span>
      ) : null}
    </div>
  );
}

export function DropdownMenuItem({
  children,
  "data-slot": slot,
}: {
  children?: ReactNode;
  "data-slot"?: string;
}) {
  return (
    <span role="menuitem" data-slot={slot}>
      {children}
    </span>
  );
}

export function ResponsiveSheet({
  open,
  title,
  footer,
  children,
}: {
  open: boolean;
  title: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  if (!open) return null;
  return (
    <div role="dialog">
      <h2>{title}</h2>
      {children}
      {footer}
    </div>
  );
}
