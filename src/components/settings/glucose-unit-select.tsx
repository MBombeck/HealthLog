"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { showErrorToast } from "@/lib/errors/error-toast";

import { RowValueSelect } from "@/components/ui/row-value";
import { SettingRow } from "@/components/ui/setting-row";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";
import { invalidateAfterBulkWrite, queryKeys } from "@/lib/query-keys";
import { apiFetchRaw, throwApiError } from "@/lib/api/api-fetch";
import { resolveGlucoseUnit, type GlucoseUnit } from "@/lib/glucose";

/**
 * Blood-glucose display unit as a Profile dropdown.
 *
 * The preference column and its thirty-odd readers shipped in v1.2 with no
 * control to set them, so every account stayed on the mg/dL default and the
 * mmol/L half of the app was unreachable. This is the control.
 *
 * It sits beside the metric/imperial dropdown because it is the same kind of
 * setting — how a number is shown, not what is stored — but it is a separate
 * choice: metric countries are split on which unit they read glucose in, so
 * folding it into metric/imperial would get one of them wrong. The option
 * labels are the unit symbols themselves, which read the same in every
 * locale.
 *
 * Persistence mirrors the unit-system select: a change PATCHes
 * `/api/auth/me/glucose-unit` immediately and invalidates `queryKeys.authMe()`,
 * so the dashboard tiles and the glucose insight page re-render on the next
 * /me refetch, and `queryKeys.insightsTargets()`, whose payload states the
 * target ranges in the unit it was built with.
 */
export function GlucoseUnitSelect({
  isAuthenticated,
  id = "glucose-unit",
}: {
  isAuthenticated: boolean;
  id?: string;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const { user } = useAuth();

  const [optimistic, setOptimistic] = useState<GlucoseUnit | null>(null);
  const value: GlucoseUnit =
    optimistic ?? resolveGlucoseUnit(user?.glucoseUnit);

  const mutation = useMutation({
    mutationFn: async (next: GlucoseUnit) => {
      const res = await apiFetchRaw("/api/auth/me/glucose-unit", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ glucoseUnit: next }),
      });
      if (!res.ok) await throwApiError(res);
      return next;
    },
    onSuccess: async () => {
      toastWrittenOutcome("success", t("settings.dashboard.glucoseUnit.saved"));
      // The server words units and days into the answers it caches, so every
      // read is stale. The choice stays on screen until the account is back.
      void invalidateAfterBulkWrite(queryClient);
      await queryClient.invalidateQueries({ queryKey: queryKeys.authMe() });
      setOptimistic(null);
    },
    onError: (err) => {
      setOptimistic(null);
      showErrorToast(t("settings.dashboard.glucoseUnit.saveError"), {
        cause: err,
      });
    },
  });

  function handleSelect(next: GlucoseUnit) {
    if (next === value || mutation.isPending || !isAuthenticated) return;
    setOptimistic(next);
    mutation.mutate(next);
  }

  return (
    <SettingRow
      label={t("settings.dashboard.glucoseUnit.title")}
      labelFor={id}
      trailing={
        <RowValueSelect
          id={id}
          data-testid="settings-glucose-unit-select"
          value={value}
          disabled={!isAuthenticated || mutation.isPending}
          onChange={(e) => handleSelect(e.target.value as GlucoseUnit)}
        >
          {/* Unit symbols, not translated copy — they read the same
                everywhere, and a locale that "translated" one would be
                naming a different measurement. */}
          <option value="mg/dL">mg/dL</option>
          <option value="mmol/L">mmol/L</option>
        </RowValueSelect>
      }
    />
  );
}
