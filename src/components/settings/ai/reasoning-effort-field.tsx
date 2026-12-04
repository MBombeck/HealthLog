"use client";

/* ────────────────────────────────────────────────────────────────
 * Reasoning select (#1126) for the Local and OpenAI-compatible forms.
 * Same Label + NativeSelect layout as the model field above it.
 * The empty value is Default: nothing is sent and the model decides.
 * The Coach and the background jobs resolve their own thinking depth; this
 * select is the default for everything else the provider does.
 * ──────────────────────────────────────────────────────────────── */

import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useTranslations } from "@/lib/i18n/context";

import type { ReasoningEffort } from "./shared";

export function ReasoningEffortField({
  id,
  disabled = false,
  value,
  onChange,
}: {
  id: string;
  /** Locks the select while a write is in flight. */
  disabled?: boolean;
  value: ReasoningEffort | null;
  onChange: (next: ReasoningEffort | null) => void;
}) {
  const { t } = useTranslations();
  return (
    <div>
      <Label htmlFor={id}>{t("settings.ai.reasoning.label")}</Label>
      <NativeSelect
        id={id}
        value={value ?? ""}
        disabled={disabled}
        onChange={(e) =>
          onChange(
            e.target.value === "" ? null : (e.target.value as ReasoningEffort),
          )
        }
        className="mt-1"
      >
        <option value="">{t("settings.ai.reasoning.options.default")}</option>
        <option value="none">{t("settings.ai.reasoning.options.none")}</option>
        <option value="low">{t("settings.ai.reasoning.options.low")}</option>
        <option value="medium">
          {t("settings.ai.reasoning.options.medium")}
        </option>
        <option value="high">{t("settings.ai.reasoning.options.high")}</option>
      </NativeSelect>
      {/* Background jobs resolve their own level on the server
          (`BACKGROUND_REASONING_LEVEL`, the operator's cap, the usage level);
          this select never reaches them, so the field says so (#1267). */}
      <p
        data-slot="reasoning-effort-background-note"
        className="text-muted-foreground mt-1 text-xs"
      >
        {t("settings.ai.reasoning.backgroundNote")}
      </p>
    </div>
  );
}
