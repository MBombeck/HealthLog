"use client";

/* ────────────────────────────────────────────────────────────────
 * Codex (ChatGPT account) form — connect / disconnect / status.
 * ──────────────────────────────────────────────────────────────── */

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Sparkles, Trash2 } from "lucide-react";

import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { Button } from "@/components/ui/button";
import { SettingsCardActions } from "@/components/settings/_card-actions";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { apiDelete, apiPost } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { aiInputDependentKeys, invalidateKeys } from "@/lib/query-keys";

import type { InsightsSettings } from "./shared";
import { InlineAction } from "@/components/ui/inline-action";
import { dropParams, writeUrlState } from "@/lib/url-state";

export function CodexProviderForm({
  settings,
}: {
  settings: InsightsSettings | null | undefined;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();

  const [msg, setMsg] = useState<string | null>(null);
  const [msgType, setMsgType] = useState<"success" | "error" | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const [deviceCode, setDeviceCode] = useState<{
    userCode: string;
    verificationUrl: string;
    intervalSeconds: number;
  } | null>(null);
  const [devicePolling, setDevicePolling] = useState(false);

  // OAuth callback handler — reads `?codex_connected=true|codex_error=…`
  // from the URL and surfaces an inline message.
  const [oauthOutcome] = useState<
    { kind: "connected" } | { kind: "error" } | null
  >(() => {
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    if (params.get("codex_connected") === "true") return { kind: "connected" };
    if (params.get("codex_error")) return { kind: "error" };
    return null;
  });

  useEffect(() => {
    if (!oauthOutcome) return;
    writeUrlState(dropParams("codex_connected", "codex_error"), {
      afterPaint: true,
    });
    if (oauthOutcome.kind === "connected") {
      void invalidateKeys(queryClient, aiInputDependentKeys);
    }
  }, [oauthOutcome, queryClient]);

  const [oauthMsgSeeded, setOauthMsgSeeded] = useState(false);
  if (!oauthMsgSeeded && oauthOutcome) {
    setOauthMsgSeeded(true);
    if (oauthOutcome.kind === "connected") {
      setMsg(t("settings.codexConnected"));
      setMsgType("success");
    } else {
      setMsg(t("settings.codexConnectionFailed"));
      setMsgType("error");
    }
  }

  async function handleConnect() {
    setMsg(null);
    setDevicePolling(true);
    try {
      const data = await apiPost<{
        userCode: string;
        verificationUrl: string;
        intervalSeconds: number;
      }>("/api/auth/codex/device-start");
      setDeviceCode({
        userCode: data.userCode,
        verificationUrl: data.verificationUrl,
        intervalSeconds: data.intervalSeconds,
      });
    } catch (err) {
      setMsg(localizedApiError(err, t, "settings.codexConnectionFailed"));
      setMsgType("error");
      setDevicePolling(false);
    }
  }

  useEffect(() => {
    if (!deviceCode) return;
    let cancelled = false;
    const intervalMs = Math.max(deviceCode.intervalSeconds, 3) * 1000;

    async function tick() {
      try {
        const data = await apiPost<{ status?: string } | null>(
          "/api/auth/codex/device-poll",
        );
        if (cancelled) return;
        if (data?.status === "connected") {
          setDeviceCode(null);
          setDevicePolling(false);
          setMsg(t("settings.codexConnected"));
          setMsgType("success");
          void invalidateKeys(queryClient, aiInputDependentKeys);
          return;
        }
        if (!cancelled) setTimeout(tick, intervalMs);
      } catch (err) {
        if (cancelled) return;
        setMsg(localizedApiError(err, t, "settings.codexConnectionFailed"));
        setMsgType("error");
        setDeviceCode(null);
        setDevicePolling(false);
      }
    }

    const handle = setTimeout(tick, intervalMs);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceCode]);

  function handleCancelDevice() {
    setDeviceCode(null);
    setDevicePolling(false);
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    setMsg(null);
    try {
      await apiDelete("/api/auth/codex/disconnect");
      setMsg(t("settings.codexDisconnected"));
      setMsgType("success");
      void invalidateKeys(queryClient, aiInputDependentKeys);
    } catch (err) {
      setMsg(localizedApiError(err, t, "settings.savingError"));
      setMsgType("error");
    } finally {
      setDisconnecting(false);
    }
  }

  const status = settings?.codexStatus;
  const isConnected = status === "connected";

  return (
    <div data-testid="ai-provider-config-codex" className="space-y-4">
      {isConnected || status === "expired" ? (
        <CodexConnectionRow
          settings={settings}
          connected={isConnected}
          disconnecting={disconnecting}
          onDisconnect={handleDisconnect}
        />
      ) : null}

      {msg && (
        <p
          role="alert"
          className={`text-sm ${msgType === "success" ? "text-success" : "text-destructive"}`}
        >
          {msg}
        </p>
      )}

      {settings?.codexOauthConfigured === false ? (
        <p className="text-muted-foreground text-xs italic">
          {t("settings.ai.oauthNotConfigured")}
        </p>
      ) : isConnected ? null : deviceCode ? (
        <div className="space-y-3">
          <p className="text-sm font-medium">
            {t("settings.ai.deviceCodeHeading")}
          </p>
          <ol className="text-muted-foreground list-decimal space-y-2 pl-5 text-sm">
            <li>
              {t("settings.ai.deviceCodeStep1")}{" "}
              <a
                href={deviceCode.verificationUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary font-medium underline"
              >
                {deviceCode.verificationUrl}
              </a>
            </li>
            <li>
              {t("settings.ai.deviceCodeStep2")}
              <div className="bg-card border-border mt-2 inline-flex items-center gap-2 rounded border px-3 py-2 font-mono text-lg tracking-widest">
                {deviceCode.userCode}
                <InlineAction
                  onClick={() =>
                    navigator.clipboard?.writeText(deviceCode.userCode)
                  }
                  tone="muted"
                  className="underline"
                >
                  {t("settings.ai.deviceCodeCopy")}
                </InlineAction>
              </div>
            </li>
            <li>{t("settings.ai.deviceCodeStep3")}</li>
          </ol>
          <div className="flex items-center gap-3 text-xs">
            {devicePolling && (
              <span className="text-muted-foreground inline-flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" />
                {t("settings.ai.deviceCodeWaiting")}
              </span>
            )}
            <button
              type="button"
              onClick={handleCancelDevice}
              className="text-muted-foreground hover:text-foreground underline"
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <SettingsCardActions>
          <Button
            size="sm"
            variant="outline"
            onClick={handleConnect}
            disabled={devicePolling}
          >
            {devicePolling ? (
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            {t("settings.ai.codex.connectButton")}
          </Button>
        </SettingsCardActions>
      )}
    </div>
  );
}

/**
 * Since when the account is connected and, once one has answered, on which
 * model; whether it works is the card's chip to say. An expired sign-in asks
 * for a new one.
 */
function CodexConnectionRow({
  settings,
  connected,
  disconnecting,
  onDisconnect,
}: {
  settings: InsightsSettings | null | undefined;
  connected: boolean;
  disconnecting: boolean;
  onDisconnect: () => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  let label = t("settings.integrationList.reason.reauthRequired");
  if (connected) {
    label = settings?.codexConnectedAt
      ? t("settings.ai.connectedSince", {
          when: fmt.dateTime(settings.codexConnectedAt),
        })
      : t("setup.person.sources.connected");
  }
  return (
    <SettingRows>
      <SettingRow
        data-slot="codex-connection"
        label={label}
        meta={
          connected && settings?.codexModel
            ? t("settings.ai.codex.modelInUse", { model: settings.codexModel })
            : undefined
        }
        trailing={
          connected ? (
            <ConfirmButton
              slot="settings-codex-disconnect"
              destructive
              variant="outline"
              size="sm"
              className="text-destructive shrink-0"
              icon={<Trash2 className="h-4 w-4" />}
              label={t("settings.ai.codex.disconnectButton")}
              title={t("settings.ai.codex.disconnectTitle")}
              body={t("settings.ai.codex.disconnectBody")}
              confirmLabel={t("settings.ai.codex.disconnectConfirm")}
              pending={disconnecting}
              onConfirm={onDisconnect}
            />
          ) : undefined
        }
      />
    </SettingRows>
  );
}
