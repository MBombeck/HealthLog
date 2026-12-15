import type { ComponentProps } from "react";

import { Input } from "@/components/ui/input";
import type { TargetUnitAdapter } from "@/lib/targets/target-unit-display";

type GoalValueInputProps = Omit<
  ComponentProps<typeof Input>,
  "type" | "step" | "min" | "max" | "inputMode"
> & {
  /** The metric's unit adapter; its `step` is the field's grid. */
  units: Pick<TargetUnitAdapter, "step">;
  /** Guardrails in the display unit, the `min` that anchors the grid. */
  bounds: { min: number; max: number };
};

/**
 * One numeric goal field, for every surface that edits a target band: the
 * goals card on the user's own record, the managed-record goals form and the
 * target sheet. The step and its base come from the metric, never from the
 * seeded value: with no `step` the browser assumes 1, and with no `min` it
 * anchors that grid at whatever the field was seeded with, so a seed of
 * 36.26 kg refused 36.2 and accepted only 35.26 and 36.26. `min` is a
 * guardrail on the unit's own grid, so the grid is the unit's natural one.
 */
export function GoalValueInput({
  units,
  bounds,
  ...props
}: GoalValueInputProps) {
  return (
    <Input
      {...props}
      type="number"
      inputMode={units.step >= 1 ? "numeric" : "decimal"}
      step={units.step}
      min={bounds.min}
      max={bounds.max}
    />
  );
}
