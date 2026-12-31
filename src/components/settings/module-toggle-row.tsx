"use client";

import { MODULE_ICONS } from "@/components/settings/module-icons";
import { PageCustomizeButton } from "@/components/ui/page-customize";
import { SwitchRow } from "@/components/ui/switch-row";
import { useTranslations } from "@/lib/i18n/context";
import { moduleRowId } from "@/lib/modules/groups";
import { MODULE_REGISTRY, type ModuleKey } from "@/lib/modules/registry";

/**
 * One module and its switch, on the person's Modules page and the operator's:
 * the module's icon and name, and nothing under it, so every row is one
 * height. A module with settings of its own has the wrench left of the
 * switch. The one line a row may carry is the reason its switch is locked.
 *
 * Presentation only: the page owns the write and the refresh after it.
 */
export function ModuleToggleRow({
  moduleKey,
  enabled,
  settingsHref,
  disabledReason,
  pending = false,
  onToggle,
}: {
  moduleKey: ModuleKey;
  enabled: boolean;
  /** Where the module's own settings are, for the wrench. */
  settingsHref?: string;
  /**
   * Why the switch cannot be flipped (the operator turned the module off, a
   * switch above it is off). Locks the switch, instead of one that takes the
   * tap and snaps back.
   */
  disabledReason?: string;
  /** A write is on its way. */
  pending?: boolean;
  onToggle: (next: boolean) => void;
}) {
  const { t } = useTranslations();
  const label = t(MODULE_REGISTRY[moduleKey].labelKey);
  return (
    // `id="module-<key>"` is the anchor other pages link to when they show a
    // module's state and send the person here to change it.
    <div id={moduleRowId(moduleKey)} className="scroll-mt-28">
      <SwitchRow
        id={`module-toggle-${moduleKey}`}
        icon={MODULE_ICONS[moduleKey]}
        label={label}
        description={disabledReason}
        action={
          settingsHref ? (
            <PageCustomizeButton
              href={settingsHref}
              label={t("settings.sections.modules.customize", { name: label })}
            />
          ) : undefined
        }
        checked={enabled}
        disabled={disabledReason !== undefined}
        aria-busy={pending || undefined}
        // Not disabled while a write is on its way: a disabled switch loses
        // the keyboard focus.
        onCheckedChange={(next) => {
          if (!pending) onToggle(next);
        }}
      />
    </div>
  );
}
