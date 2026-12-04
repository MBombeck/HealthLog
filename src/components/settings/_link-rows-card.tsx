"use client";

import * as React from "react";
import type { LucideIcon } from "lucide-react";

import { SettingsCard } from "@/components/settings/settings-card";
import { SettingLinkRow } from "@/components/ui/setting-link-row";
import { SettingRows } from "@/components/ui/setting-row";

/**
 * One way out of a Settings page: where a setting lives when it is not on
 * this page, or a page of its own that belongs beside these cards.
 */
export interface SettingsLinkRowItem {
  href: string;
  label: React.ReactNode;
  /** What the destination is set to ("Active"), before the chevron. */
  value?: React.ReactNode;
  /** A consequence the name does not show; one short line. */
  meta?: React.ReactNode;
  icon?: LucideIcon;
  /** Deep-link target, rendered as the row's `id`. */
  anchor?: string;
  /** `data-slot` of the row, for a test that looks for this way out. */
  slot?: string;
}

/**
 * The ways out of a page as the rows of one card. A card whose whole content
 * is a button to another page is a row; several of them on one page are the
 * rows of one card, not a stack of cards with one button each.
 *
 * `children` are further rows after the links.
 */
export function SettingsLinkRowsCard({
  links,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SettingsCard>, "flush" | "children"> & {
  links: ReadonlyArray<SettingsLinkRowItem>;
  children?: React.ReactNode;
}) {
  return (
    <SettingsCard flush {...props}>
      <SettingRows>
        {links.map((link) => (
          <SettingLinkRow
            key={link.href}
            id={link.anchor}
            {...(link.slot ? { "data-slot": link.slot } : {})}
            href={link.href}
            label={link.label}
            value={link.value}
            meta={link.meta}
            icon={link.icon}
            className={link.anchor ? "scroll-mt-28" : undefined}
          />
        ))}
        {children}
      </SettingRows>
    </SettingsCard>
  );
}
