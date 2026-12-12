"use client";

import { useState } from "react";

import {
  foldDaysLabel,
  useDenseIntradayFold,
  useUpdateDenseIntradayFold,
} from "@/lib/queries/use-dense-intraday-fold";
import { ChoiceChip } from "@/components/onboarding/choice-chip";
import { StepActions } from "@/components/onboarding/step-actions";
import { StepHeading } from "@/components/onboarding/step-heading";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { useTranslations } from "@/lib/i18n/context";
import {
  DENSE_INTRADAY_FOLD_DAY_CHOICES,
  type DenseIntradayFoldDays,
} from "@/lib/measurements/dense-intraday-fold-choices";

import { useServerStep } from "./use-server-step";

type Keep = `${DenseIntradayFoldDays}` | "forever";

/**
 * How long raw heart rate, SpO2 and HRV samples stay before the fold turns
 * them into hourly means (1.51). Asked once; the row the server runs on is
 * chosen (90 days unless changed), and "Keep every sample" switches the fold
 * off. Written through the admin fold route that Admin › System status uses.
 * While the environment locks the fold off, the step says so and asks
 * nothing.
 */
export function DataStep() {
  const { t } = useTranslations();
  const fold = useDenseIntradayFold();
  const update = useUpdateDenseIntradayFold();
  const step = useServerStep("data");
  const [choice, setChoice] = useState<Keep | null>(null);
  const [working, setWorking] = useState(false);
  const state = fold.data;
  const current: Keep | null = state
    ? state.enabled
      ? (String(state.days) as Keep)
      : "forever"
    : null;
  const selected = choice ?? current;
  const locked = state?.lockedByEnv === true;

  async function next() {
    if (!selected || working) return;
    setWorking(true);
    try {
      if (!locked && selected !== current) {
        await update.mutateAsync(
          selected === "forever"
            ? { enabled: false }
            : {
                enabled: true,
                days: Number(selected) as DenseIntradayFoldDays,
              },
        );
      }
      await step.record("done");
    } catch (err) {
      setWorking(false);
      step.fail(err);
    }
  }

  return (
    <section
      aria-labelledby="server-setup-data-title"
      className="flex flex-1 flex-col"
      data-slot="server-setup-step"
      data-step="data"
    >
      <StepHeading
        id="server-setup-data-title"
        title={t("setup.server.data.title")}
        description={
          locked
            ? t("admin.denseFold.lockedByEnv")
            : t("setup.server.data.body")
        }
      />
      {fold.isError ? (
        <QueryErrorRow
          error={fold.error}
          message={t("admin.denseFold.loadError")}
          onRetry={() => void fold.refetch()}
          retryLabel={t("common.retry")}
        />
      ) : locked ? null : (
        <fieldset className="grid gap-2">
          <legend className="sr-only">{t("setup.server.data.title")}</legend>
          {DENSE_INTRADAY_FOLD_DAY_CHOICES.map((days) => (
            <ChoiceChip
              key={days}
              name="server-setup-data"
              value={String(days)}
              kind="single"
              checked={selected === String(days)}
              onChange={() => setChoice(String(days) as Keep)}
              label={foldDaysLabel(days, t)}
            />
          ))}
          <ChoiceChip
            name="server-setup-data"
            value="forever"
            kind="single"
            checked={selected === "forever"}
            onChange={() => setChoice("forever")}
            label={t("setup.server.data.forever")}
          />
        </fieldset>
      )}
      <StepActions
        primary={{
          label: t("onboarding.shell.next"),
          onClick: () => void next(),
          disabled: !selected,
        }}
        pending={working || step.pending}
      />
    </section>
  );
}
