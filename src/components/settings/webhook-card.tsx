"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Webhook } from "lucide-react";

import { FieldGroup } from "@/components/ui/field-group";
import { Button } from "@/components/ui/button";
import { SettingsCardActions } from "@/components/settings/_card-actions";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SettingRows } from "@/components/ui/setting-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { PasswordInput } from "@/components/ui/password-input";
import { NativeSelect } from "@/components/ui/native-select";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { CardQueryBody } from "@/components/settings/_card-query-body";
import { useChannelStatusTone } from "@/components/settings/notification-status-card";
import { StatusChip } from "@/components/ui/status-chip";
import { TestConnectionButton } from "@/components/settings/test-connection-button";
import { isWebhookFormDirty } from "@/components/settings/channel-form-dirty";
import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import {
  channelSaveError,
  useChannelEnabledToggle,
} from "@/components/settings/notification-channel-toggle";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { apiFetchRaw, apiGet, throwApiError } from "@/lib/api/api-fetch";
import type { WebhookPayloadFormat } from "@/lib/notifications/types";
import { Disclosure } from "@/components/ui/disclosure";

interface WebhookSettings {
  enabled: boolean;
  url: string;
  headerName: string;
  hasHeaderValue: boolean;
  format?: WebhookPayloadFormat;
}

export function WebhookCard({ isAuthenticated }: { isAuthenticated: boolean }) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");
  const [headerName, setHeaderName] = useState("");
  const [headerValue, setHeaderValue] = useState("");
  const [format, setFormat] = useState<WebhookPayloadFormat>("generic");
  const [saveError, setSaveError] = useState<string | null>(null);

  const settingsQuery = useQuery({
    queryKey: queryKeys.settingsWebhook(),
    queryFn: async () => {
      return apiGet<WebhookSettings>("/api/settings/webhook");
    },
    enabled: isAuthenticated,
  });
  const settings = settingsQuery.data;

  // React-recommended sync-from-server pattern (no setState-in-effect).
  const settingsKey = settings
    ? `${settings.url}|${settings.headerName}|${settings.format ?? "generic"}`
    : null;
  const [seededKey, setSeededKey] = useState<string | null>(null);
  if (settingsKey && settingsKey !== seededKey) {
    setSeededKey(settingsKey);
    setUrl(settings!.url);
    setHeaderName(settings!.headerName);
    setFormat(settings!.format === "gotify" ? "gotify" : "generic");
  }
  const dirty = isWebhookFormDirty(
    { url, headerName, headerValue, format },
    settings,
  );
  // The enable switch saves on tap; the form's Save covers the fields below.
  const toggle = useChannelEnabledToggle<WebhookSettings>(
    "/api/settings/webhook",
    queryKeys.settingsWebhook(),
  );

  const save = useMutation({
    mutationFn: async () => {
      const res = await apiFetchRaw("/api/settings/webhook", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url,
          headerName: headerName || undefined,
          headerValue: headerValue || undefined,
          format,
          enabled: settings?.enabled ?? false,
        }),
      });
      if (!res.ok) await throwApiError(res);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.settingsWebhook() });
      setSaveError(null);
      toastWrittenOutcome("success", t("settings.saved"));
      setHeaderValue("");
    },
    // A form shows its refusal inline, next to the fields it is about.
    onError: (err) => {
      setSaveError(channelSaveError(err, t));
    },
  });

  const statusTone = useChannelStatusTone(
    "webhook",
    isAuthenticated,
    Boolean(settings && settings.enabled && Boolean(settings.url)),
  );

  return (
    <SettingsCard>
      <SettingsCardHeader
        icon={Webhook}
        title={t("settings.webhook")}
        status={settings ? <StatusChip tone={statusTone} /> : null}
      />

      <CardQueryBody query={settingsQuery} slot="webhook-settings">
        <div className="space-y-4">
          <SettingRows>
            <SwitchRow
              label={t("settings.webhookEnable")}
              id="webhook-toggle"
              checked={settings?.enabled ?? false}
              onCheckedChange={(checked) => toggle.mutate(checked)}
              disabled={!settings || save.isPending || toggle.isPending}
            />
          </SettingRows>

          <Disclosure
            data-fold
            framed
            summary={t("settings.integrationCard.setUp")}
          >
            <form
              onSubmit={(e) => {
                e.preventDefault();
                save.mutate();
              }}
              className="space-y-4"
            >
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="webhook-url">
                    {t("settings.webhookUrl")}
                  </Label>
                  <Input
                    id="webhook-url"
                    placeholder="https://gotify.example.com/message?token=..."
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                  />
                </div>
                <div className="space-y-2 sm:col-span-2">
                  <Label htmlFor="webhook-format">
                    {t("settings.webhookFormat")}
                  </Label>
                  <NativeSelect
                    id="webhook-format"
                    value={format}
                    onChange={(e) =>
                      setFormat(
                        e.target.value === "gotify" ? "gotify" : "generic",
                      )
                    }
                  >
                    <option value="generic">
                      {t("settings.webhookFormatGeneric")}
                    </option>
                    <option value="gotify">
                      {t("settings.webhookFormatGotify")}
                    </option>
                  </NativeSelect>
                  <p className="text-muted-foreground text-xs">
                    {format === "gotify"
                      ? t("settings.webhookFormatGotifyHint")
                      : t("settings.webhookFormatGenericHint")}
                  </p>
                </div>
                <FieldGroup
                  htmlFor="webhook-header-name"
                  label={t("settings.webhookHeaderName")}
                >
                  <Input
                    id="webhook-header-name"
                    placeholder="Authorization"
                    value={headerName}
                    onChange={(e) => setHeaderName(e.target.value)}
                  />
                </FieldGroup>
                <FieldGroup
                  htmlFor="webhook-header-value"
                  label={t("settings.webhookHeaderValue")}
                >
                  <PasswordInput
                    id="webhook-header-value"
                    placeholder={
                      settings?.hasHeaderValue
                        ? t("settings.withingsCredentialsSavedPlaceholder")
                        : t("common.optional")
                    }
                    value={headerValue}
                    onChange={(e) => setHeaderValue(e.target.value)}
                  />
                </FieldGroup>
              </div>

              {saveError && (
                <p role="alert" className="text-destructive text-sm">
                  {saveError}
                </p>
              )}

              <SettingsCardActions>
                <TestConnectionButton
                  endpoint="/api/settings/webhook/test"
                  disabled={!settings?.enabled}
                  unsavedChanges={dirty}
                />
                <Button
                  size="sm"
                  type="submit"
                  disabled={save.isPending || toggle.isPending}
                >
                  {save.isPending && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
                  )}
                  {t("common.save")}
                </Button>
              </SettingsCardActions>
            </form>
          </Disclosure>
        </div>
      </CardQueryBody>
    </SettingsCard>
  );
}
