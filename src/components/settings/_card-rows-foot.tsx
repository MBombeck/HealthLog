import * as React from "react";

import { SettingsCardActions } from "@/components/settings/_card-actions";
import { CARD_FOOT } from "@/components/settings/_card-note";

/**
 * The action row of a `flush` card whose body is `SettingRows`: the card has
 * no padding of its own, so the foot carries the rows' inset and the same
 * hairline that separates them.
 */
export function SettingsCardRowsFoot({
  children,
  ...props
}: React.ComponentProps<typeof SettingsCardActions>) {
  return (
    <div data-slot="settings-card-rows-foot" className={CARD_FOOT}>
      <SettingsCardActions {...props}>{children}</SettingsCardActions>
    </div>
  );
}
