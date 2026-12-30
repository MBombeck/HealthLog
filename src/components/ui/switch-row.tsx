"use client";

import * as React from "react";
import type { LucideIcon } from "lucide-react";

import { SettingRow } from "@/components/ui/setting-row";
import { Switch } from "@/components/ui/switch";

/**
 * A switch with its name and, when it needs one, a sentence about what it
 * does. The name is on the left, the switch on the right of the same line at
 * every width.
 *
 * Five shapes did this job: the switch under the title, the switch in a row
 * of its own below the text on a phone (Admin), a name with a colon and a
 * 14 px description (Cycle), a `<label>` wrapped around a span and the
 * switch, and a bare `Label` beside it. They disagreed on where the switch
 * stands, whether the name ends in a colon and how large the description is.
 *
 * It is a `SettingRow` with a switch in its trailing slot, so it has the
 * height (at least 56 px), the name and the meta line of every other row of
 * a settings card, and takes the card's inset inside `SettingRows`.
 *
 * What this owns:
 *
 * - **The place of the switch**: right, vertically centred on the row, at
 *   every width, whether the row is one line or carries a description. It
 *   never drops under the text. (It used to top-align with the name once a
 *   description was present, so a card mixing both kinds of row had its
 *   switches on two different lines.)
 * - **The name**: a `Label` bound to the switch, `text-sm font-medium`, no
 *   colon (it names a choice, it does not caption a field).
 * - **The description**: one muted `text-xs` line, announced with the switch.
 * - **The icon**, when the row has one: muted, beside the name.
 *
 * Every other prop goes to the switch itself (`id`, `checked`,
 * `onCheckedChange`, `disabled`, `aria-*`, `data-*`), so a row is written
 * the way a switch is. `className` is the row's; it is there for the rows
 * that still set a height or padding of their own and goes when they move
 * into `SettingRows`. `children` are further lines under the description (a
 * note on why the switch is locked, a link to a fuller page).
 *
 * The one other place a switch may stand is a card header's `status` slot,
 * for a switch that turns the whole card on or off.
 */
export function SwitchRow({
  label,
  description,
  icon: Icon,
  action,
  className,
  children,
  id,
  ...switchProps
}: Omit<React.ComponentProps<typeof Switch>, "children" | "className"> & {
  label: React.ReactNode;
  description?: React.ReactNode;
  icon?: LucideIcon;
  /** One icon button left of the switch, for a row that also has a page. */
  action?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  const generatedId = React.useId();
  const switchId = id ?? generatedId;
  const descriptionId = description ? `${switchId}-description` : undefined;
  return (
    <SettingRow
      data-slot="switch-row"
      label={label}
      labelFor={switchId}
      meta={description}
      metaId={descriptionId}
      icon={Icon}
      className={className}
      trailing={
        <>
          {/* A 44 px target in a 56 px row: it reaches into the row's own
              padding, so the row stays as high as one without. */}
          {action ? <span className="-my-2 flex">{action}</span> : null}
          <Switch
            id={switchId}
            aria-describedby={descriptionId}
            {...switchProps}
            className="shrink-0"
          />
        </>
      }
    >
      {children}
    </SettingRow>
  );
}
