import * as React from "react";
import Link from "next/link";

import { RowValue } from "@/components/ui/row-value";
import { SettingRow } from "@/components/ui/setting-row";
import { cn } from "@/lib/utils";

/**
 * A settings row that leads somewhere: the name, the current value when
 * there is one, and a chevron. The whole row is the link, so it carries no
 * button.
 *
 * It lives beside `setting-row.tsx`, not in it: the value is a `RowValue`,
 * and that module also holds the date and time values with their pickers.
 * Every `SwitchRow` imports the row, so one module for both put the pickers
 * on each page that shows a switch (4 KB gzip on the layout settings page).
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

export { SettingLinkRow };
