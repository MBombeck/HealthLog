"use client";

/**
 * v1.5.5 D-3 §9.7 / C-E3-1 — Phase-config editor inside a focused
 * `<ResponsiveSheet>`.
 *
 * Resurrects the v1.5.4 `{ medicationId, open, onOpenChange }` contract
 * but inside a Sheet (mobile bottom / desktop right) instead of inline
 * on the settings row. Every scheduled medication has phases (the reminder
 * worker reads them for all of them); the sheet is reached from the
 * Schedule tab's reminder card.
 *
 * Body hosts the four-row green/yellow/orange/red grid with mode
 * (MINUTES / PERCENT) and value inputs, an `[Auf Standard]` reset, and
 * the `[Speichern]` save. The save invalidates
 * `medicationPhaseConfig(id)` + `medicationDependentKeys` then closes.
 *
 * The sheet hosts ONLY the editor form. Per C-E4-4 a row-edit Sheet
 * never carries a destructive action; the only buttons here are
 * "reset to default" (non-destructive — it stays in the form before
 * the user saves) and "save".
 *
 * State pattern: the editor form is keyed by the server snapshot so a
 * fresh server fetch (after the parent invalidates the bundle)
 * replaces local edits with the canonical state. This sidesteps the
 * React-19 "setState in effect" lint rule.
 */

import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";
import { Loader2 } from "lucide-react";

import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { Label } from "@/components/ui/label";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { ReminderPlanLine } from "@/components/medications/detail/overview-status-section";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useTranslations } from "@/lib/i18n/context";
import {
  invalidateKeys,
  medicationDependentKeys,
  queryKeys,
} from "@/lib/query-keys";
import { apiGet, apiPut } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import { QueryErrorRow } from "@/components/ui/query-error-row";

type PhaseMode = "MINUTES" | "PERCENT";

interface PhaseRow {
  value: number;
  mode: PhaseMode;
}

interface PhaseConfig {
  green: PhaseRow;
  yellow: PhaseRow;
  orange: PhaseRow;
  red: PhaseRow;
}

const DEFAULT_CONFIG: PhaseConfig = {
  green: { value: 60, mode: "MINUTES" },
  yellow: { value: 30, mode: "MINUTES" },
  orange: { value: 0, mode: "MINUTES" },
  red: { value: 240, mode: "MINUTES" },
};

/**
 * What each phase does, in words: the phases are named after the dose
 * state they announce (due, still due, overdue, missed), not after the
 * traffic-light colours they used to carry.
 */
const PHASE_HINT_KEYS: Record<keyof PhaseConfig, string> = {
  green: "medications.phaseGreenHint",
  yellow: "medications.phaseYellowHint",
  orange: "medications.phaseOrangeHint",
  red: "medications.phaseRedHint",
};

const PHASE_KEYS: Array<keyof PhaseConfig> = [
  "green",
  "yellow",
  "orange",
  "red",
];

export interface PhaseConfigSheetProps {
  medicationId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

interface PhaseConfigApiPayload {
  greenValue: number;
  greenMode: PhaseMode;
  yellowValue: number;
  yellowMode: PhaseMode;
  orangeValue: number;
  orangeMode: PhaseMode;
  redValue: number;
  redMode: PhaseMode;
}

function fromApi(payload: PhaseConfigApiPayload): PhaseConfig {
  return {
    green: { value: payload.greenValue, mode: payload.greenMode },
    yellow: { value: payload.yellowValue, mode: payload.yellowMode },
    orange: { value: payload.orangeValue, mode: payload.orangeMode },
    red: { value: payload.redValue, mode: payload.redMode },
  };
}

function toApi(cfg: PhaseConfig): PhaseConfigApiPayload {
  return {
    greenValue: cfg.green.value,
    greenMode: cfg.green.mode,
    yellowValue: cfg.yellow.value,
    yellowMode: cfg.yellow.mode,
    orangeValue: cfg.orange.value,
    orangeMode: cfg.orange.mode,
    redValue: cfg.red.value,
    redMode: cfg.red.mode,
  };
}

function snapshotKey(cfg: PhaseConfig): string {
  return [
    cfg.green.mode,
    cfg.green.value,
    cfg.yellow.mode,
    cfg.yellow.value,
    cfg.orange.mode,
    cfg.orange.value,
    cfg.red.mode,
    cfg.red.value,
  ].join("|");
}

export function PhaseConfigSheet({
  medicationId,
  open,
  onOpenChange,
}: PhaseConfigSheetProps) {
  const { t } = useTranslations();

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: queryKeys.medicationPhaseConfig(medicationId),
    queryFn: async () => {
      return fromApi(
        await apiGet<PhaseConfigApiPayload>(
          `/api/medications/${medicationId}/phase-config`,
        ),
      );
    },
    enabled: open,
    staleTime: 0,
  });

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("medications.phaseConfig")}
      description={t("medications.phaseConfigDescription")}
      subheader={<ReminderPlanLine medicationId={medicationId} />}
    >
      {isLoading ? (
        <div
          className="flex h-32 items-center justify-center"
          role="status"
          aria-busy="true"
          aria-live="polite"
        >
          <Loader2
            aria-hidden="true"
            className="text-primary h-6 w-6 animate-spin motion-reduce:animate-none"
          />
        </div>
      ) : isError ? (
        <QueryErrorRow
          inset
          error={error}
          slot="phase-config-error"
          onRetry={() => void refetch()}
        />
      ) : data ? (
        <PhaseConfigForm
          key={snapshotKey(data)}
          medicationId={medicationId}
          initial={data}
          onClose={() => onOpenChange(false)}
        />
      ) : null}
    </ResponsiveSheet>
  );
}

function PhaseConfigForm({
  medicationId,
  initial,
  onClose,
}: {
  medicationId: string;
  initial: PhaseConfig;
  onClose: () => void;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const [cfg, setCfg] = useState<PhaseConfig>(initial);
  const [saving, setSaving] = useState(false);

  const labels = useMemo(
    () => ({
      green: t("medications.phaseGreen"),
      yellow: t("medications.phaseYellow"),
      orange: t("medications.phaseOrange"),
      red: t("medications.phaseRed"),
    }),
    [t],
  );

  function patch(key: keyof PhaseConfig, partial: Partial<PhaseRow>) {
    setCfg((prev) => ({ ...prev, [key]: { ...prev[key], ...partial } }));
  }

  async function save() {
    setSaving(true);
    try {
      await apiPut(`/api/medications/${medicationId}/phase-config`, toApi(cfg));
      await invalidateKeys(queryClient, [
        ...medicationDependentKeys,
        queryKeys.medicationPhaseConfig(medicationId),
      ]);
      toast.success(t("medications.phaseSaved"));
      onClose();
    } catch (err) {
      showErrorToast(
        localizedApiError(err, t, "medications.detail.phases.saveFailed"),
        { cause: err },
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="space-y-3" data-slot="phase-config-grid">
        {PHASE_KEYS.map((key) => {
          const inputId = `phase-config-${key}-value`;
          return (
            <div
              key={key}
              className="grid grid-cols-[1fr_auto_120px] items-end gap-2"
            >
              <div className="space-y-0.5">
                <Label htmlFor={inputId} className="text-sm font-medium">
                  {labels[key]}
                </Label>
                <p className="text-muted-foreground text-xs">
                  {t(PHASE_HINT_KEYS[key])}
                </p>
              </div>
              <Select
                value={cfg[key].mode}
                onValueChange={(v) => patch(key, { mode: v as PhaseMode })}
              >
                <SelectTrigger
                  className="w-[100px]"
                  aria-label={t("medications.detail.phases.modeLabel", {
                    phase: labels[key],
                  })}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="MINUTES">
                    {t("medications.phaseMinutes")}
                  </SelectItem>
                  <SelectItem value="PERCENT">
                    {t("medications.phasePercent")}
                  </SelectItem>
                </SelectContent>
              </Select>
              <NumberInput
                id={inputId}
                whole
                min={0}
                max={1440}
                value={cfg[key].value}
                onValue={(value) => {
                  if (value !== null) patch(key, { value });
                }}
                className="text-right"
              />
            </div>
          );
        })}
      </div>
      <ActionPair>
        <Button
          variant="outline"
          onClick={() => setCfg(DEFAULT_CONFIG)}
          disabled={saving}
          className="min-h-11 sm:min-h-9"
          data-slot="phase-config-reset"
        >
          {t("medications.phaseResetDefaults")}
        </Button>
        <Button
          onClick={() => void save()}
          disabled={saving}
          aria-busy={saving || undefined}
          className="min-h-11 sm:min-h-9"
          data-slot="phase-config-save"
        >
          {saving && (
            <Loader2
              aria-hidden="true"
              className="h-4 w-4 animate-spin motion-reduce:animate-none"
            />
          )}
          {t("common.save")}
        </Button>
      </ActionPair>
    </div>
  );
}
