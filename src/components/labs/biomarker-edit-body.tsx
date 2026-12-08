"use client";

import { BiomarkerAliases } from "./biomarker-aliases";
import { BiomarkerForm } from "./biomarker-form";
import { BiomarkerUnits } from "./biomarker-units";

/**
 * The body of the marker's edit sheet: its definition, aliases and units.
 * A module of its own so the marker page loads it on the first open of the
 * sheet rather than on its first load.
 */
export function BiomarkerEditBody({
  marker,
  footerSlot,
  onSuccess,
  onCancel,
}: {
  marker: React.ComponentProps<typeof BiomarkerForm>["existing"] &
    React.ComponentProps<typeof BiomarkerUnits>["marker"];
  footerSlot: HTMLElement | null;
  onSuccess: React.ComponentProps<typeof BiomarkerForm>["onSuccess"];
  onCancel: () => void;
}) {
  return (
    <div className="space-y-6">
      <BiomarkerForm
        existing={marker}
        footerSlot={footerSlot}
        onSuccess={onSuccess}
        onCancel={onCancel}
      />
      <BiomarkerAliases marker={marker} canEdit />
      <BiomarkerUnits marker={marker} canEdit />
    </div>
  );
}
