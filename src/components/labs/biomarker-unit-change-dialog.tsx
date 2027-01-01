"use client";

import { useState } from "react";

import { ConfirmDialog } from "@/components/ui/confirm-button";
import { Input } from "@/components/ui/input";
import { useTranslations } from "@/lib/i18n/context";
import { labUnitDisplay, withLabUnit } from "@/lib/labs/dimensionless";

import { parseMarkerFactor } from "./biomarker-units";
import { useLabNumber } from "./use-lab-format";

/** What the server says about a unit change it has not made yet. */
export interface UnitChangeQuestion {
  /** The marker's unit now. */
  from: string;
  /** How many stored values the change converts. */
  count: number;
  /** Nothing knows the pair: the person says the factor. */
  factorNeeded: boolean;
  /** The newest value before and after; null when there is none to show. */
  value: number | null;
  converted: number | null;
}

/**
 * The question before a marker's unit changes: how many stored values are
 * converted, one of them before and after, and the factor when neither the
 * marker nor the tables know it. A module of its own, loaded when the question
 * comes up.
 */
export function BiomarkerUnitChangeDialog({
  question,
  to,
  onConfirm,
  onClose,
}: {
  question: UnitChangeQuestion;
  to: string;
  onConfirm: (factor: number | undefined) => void;
  onClose: () => void;
}) {
  const { t, locale } = useTranslations();
  const labNumber = useLabNumber();
  const [draft, setDraft] = useState("");
  const { from, count, factorNeeded, value } = question;
  const factor = factorNeeded ? parseMarkerFactor(draft, locale) : null;
  const converted =
    factor !== null && value !== null ? value * factor : question.converted;

  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      slot="biomarker-unit-change"
      title={t("labs.biomarker.form.unitConvertTitle", {
        unit: labUnitDisplay(to),
      })}
      body={t("labs.biomarker.form.unitConvertBody", { count })}
      confirmLabel={t("labs.biomarker.form.unitConvertConfirm")}
      confirmDisabled={factorNeeded && factor === null}
      onConfirm={() => onConfirm(factor ?? undefined)}
      extra={
        <div className="space-y-3 text-sm tabular-nums">
          {factorNeeded ? (
            <div className="flex items-center gap-2">
              <span className="shrink-0">{`${withLabUnit(labNumber(1), from)} =`}</span>
              <Input
                inputMode="decimal"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder={t("labs.units.factorLabel")}
                aria-label={t("labs.units.factorLabel")}
                className="min-w-0 flex-1"
              />
              <span className="shrink-0">{labUnitDisplay(to)}</span>
            </div>
          ) : null}
          {value !== null && converted !== null ? (
            <p
              className="text-center font-medium sm:text-left"
              data-slot="biomarker-unit-change-example"
            >
              {`${withLabUnit(labNumber(value), from)} = ${withLabUnit(labNumber(converted, value), to)}`}
            </p>
          ) : null}
        </div>
      }
    />
  );
}
