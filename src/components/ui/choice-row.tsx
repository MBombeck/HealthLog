"use client";

import { RowValueSelect } from "@/components/ui/row-value";
import { SettingRow } from "@/components/ui/setting-row";

/**
 * A `SettingRow` whose value is one of a few: the name on the left, the
 * choice as a select on the right. It acts at once, like a switch.
 */
export function ChoiceRow<T extends string>({
  id,
  label,
  value,
  options,
  onChange,
}: {
  /** The select's id; the name is its label. */
  id: string;
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <SettingRow
      label={label}
      labelFor={id}
      trailing={
        <RowValueSelect
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value as T)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </RowValueSelect>
      }
    />
  );
}
