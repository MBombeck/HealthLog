"use client";

/* ────────────────────────────────────────────────────────────────
 * OpenAI form — API key + model select. No base URL: OpenAI is pinned to
 * api.openai.com, and the `baseUrl` field of the wire is the Local
 * provider's address, which a save here used to clear.
 * Save mutation flips both `aiProvider` (for the legacy single-result
 * resolver) and `aiOpenaiKeyEncrypted` (the user's key) so an OPENAI
 * pick is visible to every code path that reads the row.
 * ──────────────────────────────────────────────────────────────── */

import { useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { SettingsCardActions } from "@/components/settings/_card-actions";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { PasswordInput } from "@/components/ui/password-input";
import { apiPatch } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import { CONFIRMS_INLINE } from "@/lib/api/mutation-feedback";
import { useTranslations } from "@/lib/i18n/context";
import { aiInputDependentKeys, invalidateKeys } from "@/lib/query-keys";

import { RemoveSavedKeyButton } from "./remove-saved-key-button";

import {
  CUSTOM_MODEL_SENTINEL,
  OPENAI_MODEL_PRESETS,
  uiToLegacyProviderEnum,
  type UserAIProvider,
} from "./shared";

export function OpenAIProviderForm({
  userProvider,
}: {
  userProvider: UserAIProvider | null | undefined;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();

  const [apiKey, setApiKey] = useState("");
  const [modelChoice, setModelChoice] = useState<string>("");
  const [customModel, setCustomModel] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const submitInFlightRef = useRef(false);

  const seededKey =
    userProvider != null
      ? `${userProvider.provider ?? ""}|${userProvider.model ?? ""}`
      : null;
  const [previousSeed, setPreviousSeed] = useState<string | null>(null);
  if (seededKey && seededKey !== previousSeed) {
    setPreviousSeed(seededKey);
    if (userProvider?.provider === "OPENAI") {
      const saved = userProvider.model ?? "";
      if (
        saved &&
        (OPENAI_MODEL_PRESETS as readonly string[]).includes(saved)
      ) {
        setModelChoice(saved);
        setCustomModel("");
      } else if (saved) {
        setModelChoice(CUSTOM_MODEL_SENTINEL);
        setCustomModel(saved);
      }
    }
  }

  const effectiveModel =
    modelChoice === CUSTOM_MODEL_SENTINEL
      ? customModel.trim()
      : modelChoice.trim();

  const saveMutation = useMutation({
    // Confirms in place: the saved line above the action row.
    meta: CONFIRMS_INLINE,
    mutationFn: async () => {
      const body: Record<string, unknown> = {
        provider: uiToLegacyProviderEnum("openai"),
        model: effectiveModel || null,
      };
      if (apiKey.trim()) body.openaiKey = apiKey.trim();
      await apiPatch("/api/user/ai-provider", body);
    },
    onSuccess: () => {
      setOk(true);
      setMsg(t("common.saved"));
      setApiKey("");
      void invalidateKeys(queryClient, aiInputDependentKeys);
    },
    onError: (e) => {
      setOk(false);
      setMsg(localizedApiError(e, t, "settings.ai.errorGeneric"));
    },
    onSettled: () => {
      submitInFlightRef.current = false;
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitInFlightRef.current || saveMutation.isPending) return;
    submitInFlightRef.current = true;
    saveMutation.mutate();
  }

  return (
    <form
      data-testid="ai-provider-config-openai"
      className="space-y-4"
      onSubmit={submit}
      noValidate
    >
      <div>
        <Label htmlFor="ai-openai-key">
          {t("settings.ai.openai.apiKey")}
          {userProvider?.hasOpenaiKey && (
            <span className="text-muted-foreground ml-2 text-xs">
              {t("settings.ai.savedPreview", {
                preview: userProvider.openaiKeyPreview ?? "",
              })}
            </span>
          )}
        </Label>
        <div className="mt-1 flex flex-wrap items-center gap-2 [&>div]:min-w-0 [&>div]:flex-[1_1_12rem]">
          <PasswordInput
            id="ai-openai-key"
            data-testid="ai-openai-api-key"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={t("settings.ai.openai.apiKeyPlaceholder")}
          />
          {userProvider?.hasOpenaiKey ? (
            <RemoveSavedKeyButton field="openaiKey" />
          ) : null}
        </div>
      </div>

      <div>
        <Label htmlFor="ai-openai-model">
          {t("settings.ai.openai.modelSelect")}
        </Label>
        <NativeSelect
          id="ai-openai-model"
          data-testid="ai-openai-model"
          value={modelChoice}
          onChange={(e) => setModelChoice(e.target.value)}
          className="mt-1"
        >
          <option value="">{t("settings.ai.modelOptionDefault")}</option>
          {OPENAI_MODEL_PRESETS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
          <option value={CUSTOM_MODEL_SENTINEL}>
            {t("settings.ai.openai.modelOptionCustom")}
          </option>
        </NativeSelect>
      </div>

      {modelChoice === CUSTOM_MODEL_SENTINEL && (
        <div>
          <Label htmlFor="ai-openai-model-custom">
            {t("settings.ai.openai.modelCustomLabel")}
          </Label>
          <Input
            id="ai-openai-model-custom"
            value={customModel}
            onChange={(e) => setCustomModel(e.target.value)}
            placeholder={t("settings.ai.openai.modelCustomPlaceholder")}
            className="mt-1"
          />
        </div>
      )}

      {msg && (
        <p className={`text-xs ${ok ? "text-success" : "text-destructive"}`}>
          {msg}
        </p>
      )}

      <SettingsCardActions>
        <Button
          type="submit"
          size="sm"
          aria-busy={saveMutation.isPending || undefined}
          disabled={saveMutation.isPending}
        >
          {saveMutation.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
          ) : null}
          {t("settings.ai.saveCta")}
        </Button>
      </SettingsCardActions>
    </form>
  );
}
