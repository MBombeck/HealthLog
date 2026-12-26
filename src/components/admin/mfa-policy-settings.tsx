"use client";

import { RowValueSelect } from "@/components/ui/row-value";
import { SettingRow } from "@/components/ui/setting-row";
import { useTranslations } from "@/lib/i18n/context";
import {
  SettingsToggle,
  type AdminSettings,
  type useUpdateSettings,
} from "./_shared";

/** The grace periods an admin can pick, in days (0 = none). */
const GRACE_DAY_CHOICES = [0, 7, 14, 30, 60, 90];

/**
 * The second-factor policies (`@/lib/auth/mfa-enrollment`): for admin
 * accounts (on by default), for every account, and the grace period an
 * account a policy newly covers gets before it is confined to enrolment.
 * The server answers in `docs/ops/mfa-enforcement.md`.
 *
 * Renders three rows for the caller's `SettingRows`, and nothing until the
 * stored settings are in hand.
 */
export function MfaPolicySettings({
  settings,
  update,
}: {
  settings: AdminSettings | undefined;
  update: ReturnType<typeof useUpdateSettings>;
}) {
  const { t } = useTranslations();
  if (!settings) return null;
  const graceDays = settings.mfaGraceDays;
  const choices = GRACE_DAY_CHOICES.includes(graceDays)
    ? GRACE_DAY_CHOICES
    : [...GRACE_DAY_CHOICES, graceDays].sort((a, b) => a - b);

  return (
    <>
      <SettingsToggle
        label={t("admin.mfaRequiredForAdmins")}
        checked={settings.mfaRequiredForAdmins}
        onCheckedChange={(checked) =>
          update.mutate({ mfaRequiredForAdmins: checked })
        }
        disabled={update.isPending}
      />
      <SettingsToggle
        label={t("admin.mfaRequired")}
        checked={settings.mfaRequired}
        onCheckedChange={(checked) => update.mutate({ mfaRequired: checked })}
        disabled={update.isPending}
      />
      <SettingRow
        label={t("admin.mfaGraceDays")}
        labelFor="admin-mfa-grace-days"
        trailing={
          <RowValueSelect
            id="admin-mfa-grace-days"
            value={String(graceDays)}
            onChange={(e) =>
              update.mutate({ mfaGraceDays: Number(e.target.value) })
            }
            disabled={update.isPending}
          >
            {choices.map((days) => (
              <option key={days} value={days}>
                {days === 0
                  ? t("admin.mfaGraceDaysNone")
                  : t("admin.mfaGraceDaysOption", { count: days })}
              </option>
            ))}
          </RowValueSelect>
        }
      />
    </>
  );
}
