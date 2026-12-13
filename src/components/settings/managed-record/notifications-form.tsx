import type { FormEvent } from "react";

import { FieldGroup } from "@/components/ui/field-group";
import { Input } from "@/components/ui/input";
import { useTranslations } from "@/lib/i18n/context";

import {
  asNumber,
  asRecord,
  FormFooter,
  formNumber,
  ManagedSwitchRow,
  type SettingsFormProps,
} from "./form-kit";

export function NotificationsSettingsForm({
  settings,
  disabled,
  onSave,
  saveLabel,
  error,
}: SettingsFormProps) {
  const { t } = useTranslations();
  const preferences = asRecord(settings.notificationPreferences);
  const medication = asRecord(preferences.medication);
  const mood = asRecord(preferences.mood);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onSave({
      moodReminderEnabled: form.get("moodReminderEnabled") === "on",
      notificationPreferences: {
        medication: {
          lowStockRunwayDays:
            form.get("lowStockRunwayDays") === ""
              ? null
              : formNumber(form, "lowStockRunwayDays", 7),
          reorderLeadDays: formNumber(form, "reorderLeadDays", 10),
        },
        mood: { reminderHour: formNumber(form, "reminderHour", 22) },
      },
    });
  }

  return (
    <form className="grid gap-4 sm:grid-cols-2" onSubmit={submit}>
      <ManagedSwitchRow
        name="moodReminderEnabled"
        label={t(
          "settings.sharedRecord.managedSettings.notifications.moodReminder",
        )}
        defaultChecked={settings.moodReminderEnabled === true}
        disabled={disabled}
        className="sm:col-span-2"
      />
      <FieldGroup
        htmlFor="managed-reminder-hour"
        label={t(
          "settings.sharedRecord.managedSettings.notifications.reminderHour",
        )}
      >
        <Input
          defaultValue={asNumber(mood.reminderHour, 22)}
          disabled={disabled}
          id="managed-reminder-hour"
          max="23"
          min="0"
          name="reminderHour"
          step={1}
          type="number"
        />
      </FieldGroup>
      <FieldGroup
        htmlFor="managed-low-stock"
        label={t(
          "settings.sharedRecord.managedSettings.notifications.lowStockRunwayDays",
        )}
      >
        <Input
          defaultValue={
            medication.lowStockRunwayDays === null
              ? ""
              : asNumber(medication.lowStockRunwayDays, 7)
          }
          disabled={disabled}
          id="managed-low-stock"
          max="60"
          min="1"
          name="lowStockRunwayDays"
          step={1}
          type="number"
        />
      </FieldGroup>
      <FieldGroup
        htmlFor="managed-reorder-lead"
        label={t(
          "settings.sharedRecord.managedSettings.notifications.reorderLeadDays",
        )}
      >
        <Input
          defaultValue={asNumber(medication.reorderLeadDays, 10)}
          disabled={disabled}
          id="managed-reorder-lead"
          max="60"
          min="0"
          name="reorderLeadDays"
          step={1}
          type="number"
        />
      </FieldGroup>
      <FormFooter
        disabled={disabled}
        label={saveLabel}
        error={error}
        span="sm:col-span-2"
      />
    </form>
  );
}
