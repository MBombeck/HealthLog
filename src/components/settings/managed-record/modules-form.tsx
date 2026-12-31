import { useState, type FormEvent } from "react";

import { ModuleGroupRows } from "@/components/settings/module-group-rows";
import { useDoctorReportOff } from "@/components/settings/use-doctor-report-off";
import { apiGet } from "@/lib/api/api-fetch";
import { useTranslations } from "@/lib/i18n/context";
import {
  MODULE_GROUPS_WITH_REST,
  listedModuleGroups,
  moduleRowId,
} from "@/lib/modules/groups";
import { MODULE_REGISTRY, type ModuleKey } from "@/lib/modules/registry";
import { MANAGED_RECORD_SETTINGS_MODULE_DEFAULTS } from "@/lib/record-settings";

import { MODULE_ICONS } from "../module-icons";
import {
  asRecord,
  FormFooter,
  ManagedSwitchRow,
  type SettingsFormProps,
} from "./form-kit";

/**
 * What a Modules save actually sends.
 *
 * The direct modules ride along whether or not they moved — they are one blob
 * the route merges, and a key that did not change writes the value it already
 * had. `cycleTrackingEnabled` is not one of them: it is a DELEGATED module
 * whose column the cycle gate honours OVER the sex-derived default, so sending
 * the switch's current position on every save freezes the derivation. A record
 * created with no recorded sex derives cycle OFF; a guardian who turns Labs off
 * and saves would write that OFF as an explicit answer, and the record's sex
 * being set to FEMALE afterwards would then leave cycle off with nothing on
 * screen to say why. It also put `cycleTrackingEnabled` in the record's audit
 * trail on every save of any module.
 *
 * So it is sent only when it differs from the value the form opened on, which
 * is what the managed-record edit form's `managedProfileEditPatch` already does
 * for its own five fields.
 *
 * Exported and pure because it is the decision this form makes, and a decision
 * about what NOT to send is invisible in the rendered markup.
 */
export function managedModulesPatch(
  settings: Record<string, unknown>,
  form: FormData,
): {
  modulePreferences: Record<string, boolean>;
  cycleTrackingEnabled?: boolean;
} {
  const cycleTrackingEnabled = form.get("cycleTrackingEnabled") === "on";
  // The same expression the switch is seeded from, so "differs from what the
  // form opened on" is one statement rather than two that can drift.
  const loaded = settings.cycleTrackingEnabled === true;
  return {
    modulePreferences: Object.fromEntries(
      Object.keys(MANAGED_RECORD_SETTINGS_MODULE_DEFAULTS).map((key) => [
        key,
        form.get(key) === "on",
      ]),
    ),
    ...(cycleTrackingEnabled !== loaded ? { cycleTrackingEnabled } : {}),
  };
}

export function ModulesSettingsForm({
  settings,
  disabled,
  onSave,
  saveLabel,
  error,
}: SettingsFormProps) {
  const { t } = useTranslations();
  const preferences = asRecord(settings.modulePreferences);
  const defaults: Partial<Record<ModuleKey, boolean>> =
    MANAGED_RECORD_SETTINGS_MODULE_DEFAULTS;
  // Cycle is not one of the direct modules: its state lives in the record's
  // own cycle profile rather than in the module blob, so it has a name of its
  // own in the form (#939).
  const isOn = (key: ModuleKey) =>
    key === "cycle"
      ? settings.cycleTrackingEnabled === true
      : ((preferences[key] as boolean | undefined) ?? defaults[key]) === true;
  const listed = listedModuleGroups(
    MODULE_GROUPS_WITH_REST,
    (key) => key === "cycle" || key in defaults,
  );
  // The switches as they stand on screen, saved or not. Taken once, as each
  // row takes its own state.
  const [shown, setShown] = useState(
    () =>
      new Map(
        listed.flatMap((group) => group.modules).map((key) => [key, isOn(key)]),
      ),
  );
  // Asked at the moment of saving: a link may have been made since the form
  // was opened.
  const reportOff = useDoctorReportOff((signal) =>
    apiGet<{ settings: { openShareLinks: boolean } }>(
      "/api/record-settings/modules",
      { signal },
    ).then((data) => data.settings.openShareLinks),
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const patch = managedModulesPatch(
      settings,
      new FormData(event.currentTarget),
    );
    const save = () => onSave(patch);
    if (isOn("doctorReport") && !patch.modulePreferences.doctorReport) {
      reportOff.request(save);
    } else {
      save();
    }
  }

  return (
    <form className="space-y-4" onSubmit={submit}>
      <ModuleGroupRows
        groups={listed}
        isOn={(key) => shown.get(key) === true}
        renderRow={(key) => (
          <div id={moduleRowId(key)} className="scroll-mt-28">
            <ManagedSwitchRow
              name={key === "cycle" ? "cycleTrackingEnabled" : key}
              label={t(MODULE_REGISTRY[key].labelKey)}
              icon={MODULE_ICONS[key]}
              defaultChecked={isOn(key)}
              onChange={(on) =>
                setShown((before) => new Map(before).set(key, on))
              }
              disabled={disabled}
            />
          </div>
        )}
      />
      <FormFooter
        disabled={disabled || reportOff.looking}
        label={saveLabel}
        error={error}
      />
      {reportOff.dialog}
    </form>
  );
}
