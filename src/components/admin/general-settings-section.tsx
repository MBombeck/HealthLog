"use client";

import { localeLabels, locales } from "@/lib/i18n/config";
import { useMemo, useState } from "react";
import { SettingsCard } from "@/components/settings/settings-card";
import { CardQueryBody } from "@/components/settings/_card-query-body";
import { useTranslations } from "@/lib/i18n/context";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Label } from "@/components/ui/label";
import { RowValueSelect } from "@/components/ui/row-value";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { useAdminSettings, useUpdateSettings } from "./_shared";
import { MfaPolicySettings } from "./mfa-policy-settings";
import { listSupportedTimezones } from "@/lib/tz/format";
import { byteUnitSymbol } from "@/lib/format/bytes";
import { isEnterKey } from "@/lib/keyboard/text-entry";

// Document-vault limits: bytes on the wire, MB / GB in the UI. The bounds
// mirror the server-side schema (per-file cap hard-clamped to 100 MiB —
// single-shot GCM + bounded in-memory reads are load-bearing past that).
const MIB = 1_048_576;
const GIB = 1_073_741_824;
const MAX_FILE_MB_MIN = 1;
const MAX_FILE_MB_MAX = 100;
const QUOTA_GB_MIN = 0.1;
const QUOTA_GB_MAX = 1024;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function GeneralSettingsSection() {
  const { t, locale } = useTranslations();
  const settingsQuery = useAdminSettings();
  const settings = settingsQuery.data;
  const updateSettings = useUpdateSettings();
  // Memoised — `listSupportedTimezones()` calls the engine's
  // `Intl.supportedValuesOf('timeZone')` which returns ~400 strings.
  const zones = useMemo(() => listSupportedTimezones(), []);

  const currentDefaultTz = settings?.defaultUserTimezone ?? "";

  // Draft-while-editing pattern for the two limit inputs: null = not
  // editing (show the stored value), string = the in-progress draft.
  // Commit clamps to the schema bounds and converts to bytes.
  const [maxFileDraft, setMaxFileDraft] = useState<string | null>(null);
  const [quotaDraft, setQuotaDraft] = useState<string | null>(null);

  const storedMaxFileMb =
    settings?.documentMaxFileBytes != null
      ? String(Math.round(settings.documentMaxFileBytes / MIB))
      : "";
  const storedQuotaGb =
    settings?.documentQuotaBytes != null
      ? // eslint-disable-next-line healthlog/no-unlocalised-decimal -- value of a type="number" input, which only takes a full stop
        String(Math.round((settings.documentQuotaBytes / GIB) * 10) / 10)
      : "";

  const commitMaxFile = () => {
    if (maxFileDraft === null) return;
    const parsed = Number(maxFileDraft);
    setMaxFileDraft(null);
    if (!Number.isFinite(parsed) || maxFileDraft.trim() === "") return;
    const mb = clamp(Math.round(parsed), MAX_FILE_MB_MIN, MAX_FILE_MB_MAX);
    const bytes = mb * MIB;
    if (bytes === settings?.documentMaxFileBytes) return;
    updateSettings.mutate({ documentMaxFileBytes: bytes });
  };

  const commitQuota = () => {
    if (quotaDraft === null) return;
    const parsed = Number(quotaDraft);
    setQuotaDraft(null);
    if (!Number.isFinite(parsed) || quotaDraft.trim() === "") return;
    const gb = clamp(parsed, QUOTA_GB_MIN, QUOTA_GB_MAX);
    const bytes = Math.round(gb * GIB);
    if (bytes === settings?.documentQuotaBytes) return;
    updateSettings.mutate({ documentQuotaBytes: bytes });
  };

  const registrationOpen = settings?.registrationEnabled ?? true;

  return (
    <SettingsCard
      as="section"
      flush
      aria-label={t("admin.section.general.title")}
    >
      <CardQueryBody flush query={settingsQuery} slot="admin-general">
        <SettingRows>
          {/* While registration is open the row says what that means on an
            instance reachable from the internet: anyone can sign up. */}
          <SwitchRow
            label={t("admin.registrationEnabled")}
            description={
              registrationOpen ? (
                <span data-slot="registration-open-hint">
                  {t("admin.registrationOpenHint")}
                </span>
              ) : undefined
            }
            checked={registrationOpen}
            onCheckedChange={(checked) =>
              updateSettings.mutate({ registrationEnabled: checked })
            }
            disabled={updateSettings.isPending}
          />

          {/* Second-factor policies and their grace period: docs/ops/mfa-enforcement.md. */}
          <MfaPolicySettings settings={settings} update={updateSettings} />

          <SettingRow
            label={t("admin.defaultLanguage")}
            labelFor="admin-default-language"
            trailing={
              <RowValueSelect
                id="admin-default-language"
                value={settings?.defaultLocale ?? "de"}
                onChange={(e) =>
                  updateSettings.mutate({ defaultLocale: e.target.value })
                }
                disabled={updateSettings.isPending}
              >
                {/* Every shipped locale, not a hand-kept pair, so a new
                  language is offered here the day it ships. */}
                {locales.map((loc) => (
                  <option key={loc} value={loc}>
                    {localeLabels[loc]}
                  </option>
                ))}
              </RowValueSelect>
            }
          />
        </SettingRows>

        {/* The fields that need typing or a long list: the default timezone of
          new sign-ups (existing accounts keep theirs) and the two document
          vault limits, the per-file cap and the per-account quota. */}
        <div className="grid gap-4 border-t px-4 py-4 sm:grid-cols-3 md:px-6">
          <div className="space-y-2">
            <Label htmlFor="admin-default-timezone">
              {t("admin.defaultUserTimezone")}
            </Label>
            <NativeSelect
              id="admin-default-timezone"
              value={currentDefaultTz}
              onChange={(e) =>
                updateSettings.mutate({ defaultUserTimezone: e.target.value })
              }
              disabled={updateSettings.isPending}
            >
              <option value="">{t("admin.defaultUserTimezoneFallback")}</option>
              {/* Keep the stored value selectable even when the engine's IANA
                list does not carry it. */}
              {currentDefaultTz && !zones.includes(currentDefaultTz) && (
                <option value={currentDefaultTz}>{currentDefaultTz}</option>
              )}
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </NativeSelect>
          </div>

          <LimitField
            id="admin-document-max-file"
            label={t("admin.documentMaxFile")}
            hint={t("admin.documentMaxFileDescription")}
            unit={byteUnitSymbol("MB", locale)}
            inputMode="numeric"
            min={MAX_FILE_MB_MIN}
            max={MAX_FILE_MB_MAX}
            step={1}
            value={maxFileDraft ?? storedMaxFileMb}
            onDraft={setMaxFileDraft}
            onCommit={commitMaxFile}
            disabled={updateSettings.isPending || settings == null}
          />
          <LimitField
            id="admin-document-quota"
            label={t("admin.documentQuota")}
            hint={t("admin.documentQuotaDescription")}
            unit={byteUnitSymbol("GB", locale)}
            inputMode="decimal"
            min={QUOTA_GB_MIN}
            max={QUOTA_GB_MAX}
            step={0.1}
            value={quotaDraft ?? storedQuotaGb}
            onDraft={setQuotaDraft}
            onCommit={commitQuota}
            disabled={updateSettings.isPending || settings == null}
          />
        </div>
      </CardQueryBody>
    </SettingsCard>
  );
}

/** A document limit with its unit; it saves on Enter and on leaving it. */
function LimitField({
  id,
  label,
  hint,
  unit,
  onDraft,
  onCommit,
  ...input
}: {
  id: string;
  label: string;
  hint: string;
  unit: string;
  onDraft: (value: string) => void;
  onCommit: () => void;
} & Pick<
  React.ComponentProps<typeof Input>,
  "inputMode" | "min" | "max" | "step" | "value" | "disabled"
>) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input
          {...input}
          id={id}
          type="number"
          className="text-right tabular-nums"
          aria-describedby={`${id}-hint`}
          onChange={(e) => onDraft(e.target.value)}
          onBlur={onCommit}
          onKeyDown={(e) => {
            if (isEnterKey(e)) onCommit();
          }}
        />
        <span className="text-muted-foreground text-xs">{unit}</span>
      </div>
      <p id={`${id}-hint`} className="text-muted-foreground text-xs">
        {hint}
      </p>
    </div>
  );
}
