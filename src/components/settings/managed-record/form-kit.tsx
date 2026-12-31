import { useState, type ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SwitchRow } from "@/components/ui/switch-row";

import { SettingsCardActions } from "../_card-actions";

/** What every managed-record family form receives from the section. */
export type SettingsFormProps = {
  settings: Record<string, unknown>;
  disabled: boolean;
  onSave: (patch: unknown) => void;
  saveLabel: string;
  /** Save/validation error, rendered ABOVE the action row per §12. */
  error?: ReactNode;
};

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export function formNumber(
  form: FormData,
  name: string,
  fallback: number,
): number {
  const value = Number(form.get(name));
  return Number.isFinite(value) ? value : fallback;
}

export function ownStringValue(
  inventory: object,
  id: string,
): string | undefined {
  if (!Object.hasOwn(inventory, id)) return undefined;
  const value = Reflect.get(inventory, id);
  return typeof value === "string" ? value : undefined;
}

/**
 * The form footer, §12: the error line sits ABOVE the action row, and the
 * action row (`SettingsCardActions`) is the last thing in the form. `span`
 * lets a grid form put the footer in a full-width cell.
 */
export function FormFooter({
  disabled,
  label,
  error,
  span,
}: {
  disabled: boolean;
  label: string;
  error?: ReactNode;
  span?: string;
}) {
  return (
    <div className={span ? `${span} space-y-3` : "space-y-3"}>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <SettingsCardActions>
        <Button size="sm" disabled={disabled} type="submit">
          {label}
        </Button>
      </SettingsCardActions>
    </div>
  );
}

/**
 * A managed-settings toggle row: the kit's `SwitchRow` (the row every owner
 * switch uses) paired with a hidden mirror input so the FormData submit still
 * reads `name === "on"`. Uncontrolled at the DOM level, controlled in React so
 * the switch and its mirror stay in lockstep.
 */
export function ManagedSwitchRow({
  name,
  label,
  icon,
  defaultChecked,
  onChange,
  disabled,
  className,
}: {
  name: string;
  label: string;
  icon?: LucideIcon;
  defaultChecked: boolean;
  /** For a form that shows the switch's state somewhere else as well. */
  onChange?: (on: boolean) => void;
  disabled: boolean;
  className?: string;
}) {
  const id = `managed-switch-${name}`;
  const [on, setOn] = useState(defaultChecked);
  return (
    <SwitchRow
      id={id}
      label={label}
      icon={icon}
      checked={on}
      onCheckedChange={(next) => {
        setOn(next);
        onChange?.(next);
      }}
      disabled={disabled}
      className={className}
    >
      {/* Inside the row, so a list of these has no stray sibling between
          its rows. */}
      <input name={name} type="hidden" value={on ? "on" : "off"} />
    </SwitchRow>
  );
}
