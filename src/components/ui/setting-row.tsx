import * as React from "react";
import Link from "next/link";
import type { LucideIcon } from "lucide-react";

import { Label } from "@/components/ui/label";
import { RowValue } from "@/components/ui/row-value";
import { cn } from "@/lib/utils";

/**
 * One line of a card that sets or shows something: a switch, a value, a link
 * to where the setting lives. One shape for all three, so a card of them
 * reads as a list and not as a stack of separate layouts.
 *
 * What this owns:
 *
 * - **The height**: at least 56 px (`min-h-14`, `py-2`) at every width, with
 *   or without a meta line. It is the height of `ListItem`, so a settings
 *   card and a record list keep the same rhythm.
 * - **The left side**: the name (`text-sm font-medium`) over at most one
 *   muted `text-xs` meta line. A name that needs a paragraph is the wrong
 *   name; the meta line is for a consequence the row does not show.
 * - **The right side**: exactly one thing in `trailing`, centred on the row.
 *   A `Switch` (through `SwitchRow`), a `RowValue` or `RowValueSelect`, or
 *   the chevron of `SettingLinkRow`. Never a framed field, never two.
 * - **Who gives way**: the name and its meta line wrap rather than being cut
 *   short, so a row grows past 56 px before a sentence loses its end; a
 *   value that is too long for the rest of the row is the one cut short.
 *
 * `labelFor` binds the name to the control in `trailing` and renders it as a
 * `Label`; `metaId` lets that control announce the meta line. `children` are
 * further lines under the meta line, for the rows that still carry one.
 *
 * The row has no side padding of its own. Inside `SettingRows` it takes the
 * card's inset; on its own it stands wherever its parent puts it.
 */
function SettingRow({
  label,
  meta,
  trailing,
  icon: Icon,
  labelFor,
  metaId,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  label: React.ReactNode;
  meta?: React.ReactNode;
  trailing?: React.ReactNode;
  icon?: LucideIcon;
  /** The id of the control in `trailing`; the name becomes its `Label`. */
  labelFor?: string;
  /** An id for the meta line, for the control's `aria-describedby`. */
  metaId?: string;
  children?: React.ReactNode;
}) {
  return (
    <div
      data-slot="setting-row"
      // Stays when a variant names the row its own `data-slot`: it is how
      // `SettingRows` finds the rows it insets.
      data-setting-row=""
      data-row-type={meta ? "meta" : "single"}
      {...props}
      className={cn(
        "flex min-h-14 items-center justify-between gap-4 py-2",
        className,
      )}
    >
      {/* The name keeps two fifths of the row: a long value gives way to it
          (a `RowValue` cuts its text short), never the other way round. */}
      <div className="flex min-w-[40%] flex-1 items-start gap-3">
        {Icon ? (
          <Icon
            className="text-muted-foreground size-5 shrink-0"
            aria-hidden="true"
          />
        ) : null}
        <div data-slot="setting-row-text" className="min-w-0 flex-1">
          {labelFor ? (
            <Label
              htmlFor={labelFor}
              className="block w-fit max-w-full leading-5"
            >
              {label}
            </Label>
          ) : (
            <p className="text-sm font-medium">{label}</p>
          )}
          {meta ? (
            <p
              id={metaId}
              data-slot="setting-row-meta"
              className="text-muted-foreground text-xs"
            >
              {meta}
            </p>
          ) : null}
          {children}
        </div>
      </div>
      {trailing ? (
        <div
          data-slot="setting-row-trailing"
          className="flex min-w-0 items-center"
        >
          {trailing}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A row that leads somewhere: the name, the current value when there is one,
 * and a chevron. The whole row is the link, so it carries no button.
 */
function SettingLinkRow({
  href,
  label,
  value,
  className,
  onClick,
  ...props
}: Omit<
  React.ComponentProps<typeof SettingRow>,
  "trailing" | "labelFor" | "onClick"
> & {
  href: string;
  /** What the destination is set to, before the chevron. */
  value?: React.ReactNode;
  onClick?: React.MouseEventHandler<HTMLAnchorElement>;
}) {
  return (
    <SettingRow
      data-slot="setting-link-row"
      {...props}
      label={
        <Link
          href={href}
          onClick={onClick}
          data-slot="setting-row-action"
          className="after:absolute after:inset-0 after:content-[''] focus-visible:outline-none"
        >
          {label}
        </Link>
      }
      trailing={<RowValue chevron>{value}</RowValue>}
      className={cn(
        "hover:bg-muted/40 has-[[data-slot=setting-row-action]:focus-visible]:ring-ring/50 relative transition-colors has-[[data-slot=setting-row-action]:focus-visible]:ring-[3px] has-[[data-slot=setting-row-action]:focus-visible]:ring-inset",
        className,
      )}
    />
  );
}

/**
 * The rows of one card: a hairline between them, from card edge to card
 * edge, and nothing else. The row height is the rhythm, so the container
 * adds no gap.
 *
 * In a padded card (`SettingsCard`, `Card`) the container breaks out of the
 * card's side padding and hands the same inset to its rows, so the lines
 * reach the border while the text stays on the card's column. In a `flush`
 * `SettingsCard` there is no padding to leave: the rows keep the inset, and
 * a line separates them from the header above. In an integration sheet the
 * sheet is the frame, and the rows stand on its column without an inset.
 */
function SettingRows({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="setting-rows"
      className={cn(
        "divide-border/70 border-border/70 -mx-4 divide-y md:-mx-6",
        "[&_[data-setting-row]]:px-4 md:[&_[data-setting-row]]:px-6",
        "[[data-flush]_&]:mx-0 [[data-flush]_&:not(:first-child)]:border-t",
        "[[data-surface=sheet]_&]:mx-0 [[data-surface=sheet]_&_[data-setting-row]]:px-0",
        className,
      )}
      {...props}
    />
  );
}

export { SettingLinkRow, SettingRow, SettingRows };
