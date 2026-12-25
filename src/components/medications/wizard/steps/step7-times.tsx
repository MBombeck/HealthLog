"use client";

import { isUnmeasuredDose } from "@/lib/medications/dose-units";
import { useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Moon,
  Sun,
  Sunrise,
  Sunset,
} from "lucide-react";

import { TimesOfDayChips } from "@/components/medications/scheduling/times-of-day-chips";
import { DoseWindowEditor } from "@/components/medications/scheduling/dose-window-editor";
import type { DoseWindowScale } from "@/components/medications/scheduling/dose-window";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { UnitsPerDoseField } from "@/components/medications/units-per-dose-field";
import { useTranslations } from "@/lib/i18n/context";

import { draftTimes } from "../wizard-schedule";
import type { StepProps } from "./step1-name";

/**
 * Step 7 — Einnahmezeit(en). Reuses the v1.5 `TimesOfDayChips`
 * primitive. The preset row of sunrise / sun / sunset / moon icons
 * toggles 08:00 / 12:00 / 18:00 / 22:00 — same semantics as the
 * chips' own preset row, surfaced here as a visual continuation of
 * the wizard's icon language.
 */
const PRESETS = [
  { time: "08:00", icon: Sunrise, key: "morning" },
  { time: "12:00", icon: Sun, key: "noon" },
  { time: "18:00", icon: Sunset, key: "evening" },
  { time: "22:00", icon: Moon, key: "night" },
] as const;

/**
 * Window scale for the late-tail hint — a weekly / monthly RRULE or a
 * ≥2-day rolling cadence is day-scale (the 4-day rule); everything else
 * is intraday (the ±1h / +3h minute bands).
 */
export function scaleForCadence(
  payload: Pick<StepProps["payload"], "cadence">,
): DoseWindowScale {
  const rolling = payload.cadence.rollingIntervalDays;
  if (typeof rolling === "number" && rolling >= 2) return "dayScale";
  if (/FREQ=(WEEKLY|MONTHLY|YEARLY)/.test(payload.cadence.rrule ?? "")) {
    return "dayScale";
  }
  return "intraday";
}

export function Step7Times({ payload, applyPartial }: StepProps) {
  const { t } = useTranslations();
  // #219 — the per-time dose fields fold away behind one question; open from
  // the start when this schedule already sets one of them.
  const [overrideOpen, setOverrideOpen] = useState(
    payload.scheduleDose.trim() !== "" ||
      payload.scheduleUnitsPerDose.trim() !== "",
  );
  // An interval counted from the last dose has one time, as the server asks.
  const single = payload.cadence.kind === "rolling";
  const times = single ? draftTimes(payload) : payload.timesOfDay;
  function togglePreset(time: string) {
    const has = times.includes(time);
    if (has) {
      applyPartial({ timesOfDay: times.filter((x) => x !== time) });
    } else {
      applyPartial({
        timesOfDay: single
          ? [time]
          : [...times, time].sort((a, b) => a.localeCompare(b)),
      });
    }
  }
  return (
    <div className="space-y-3" data-slot="wizard-step7">
      <div
        role="group"
        aria-label={t("medications.wizard.steps.step7.presetsLabel")}
        className="flex flex-wrap gap-1.5"
        data-slot="wizard-preset-row"
      >
        {PRESETS.map(({ time, icon: Icon, key }) => {
          const isOn = times.includes(time);
          const label = t(`medications.wizard.steps.step7.presets.${key}`);
          return (
            <button
              key={time}
              type="button"
              aria-pressed={isOn}
              aria-label={`${label} ${time}`}
              data-slot="wizard-preset-chip"
              data-preset={key}
              data-active={isOn ? "true" : "false"}
              onClick={() => togglePreset(time)}
              className={[
                "focus-visible:ring-ring inline-flex h-11 items-center gap-1.5 rounded-md border px-3 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:outline-none",
                isOn
                  ? "bg-primary text-primary-foreground border-primary"
                  : "border-border bg-background text-foreground hover:bg-muted",
              ].join(" ")}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{time}</span>
            </button>
          );
        })}
      </div>
      <TimesOfDayChips
        value={times}
        onChange={(timesOfDay) => applyPartial({ timesOfDay })}
        maxChips={single ? 1 : 8}
        // The icon-based preset row above already offers the four
        // suggested times; suppress the chips' own labelled preset row so
        // each suggestion isn't shown twice.
        showPresets={false}
      />

      {/* v1.15.18 — the SAME per-dose window editor the Zeitplan tab uses,
          so a new med sets windows with identical semantics to an edit. */}
      <DoseWindowEditor
        timesOfDay={times}
        value={payload.doseWindows}
        onChange={(doseWindows) => applyPartial({ doseWindows })}
        scale={scaleForCadence(payload)}
      />

      {/* #219 — per-schedule dose + units override. Leaving both blank keeps
          the medication-level values, so a single-dose plan is unchanged; a
          split plan (a whole tablet in the morning, a half at noon) sets a
          different value on each schedule of ONE medication. */}
      <div
        className="border-border/60 space-y-3 rounded-lg border p-3"
        data-slot="wizard-schedule-override"
      >
        <Button
          type="button"
          variant="ghost"
          className="min-h-11 w-full justify-between px-2 sm:min-h-9"
          aria-expanded={overrideOpen}
          aria-controls="wizard-schedule-override-body"
          onClick={() => setOverrideOpen((prev) => !prev)}
          data-slot="wizard-schedule-override-toggle"
        >
          <span className="text-sm font-medium">
            {t("medications.wizard.steps.step7.overrideToggle")}
          </span>
          {overrideOpen ? (
            <ChevronUp aria-hidden="true" className="h-4 w-4" />
          ) : (
            <ChevronDown aria-hidden="true" className="h-4 w-4" />
          )}
        </Button>
        {overrideOpen && (
          <div id="wizard-schedule-override-body" className="space-y-3">
            <p className="text-muted-foreground text-xs">
              {t("medications.wizard.steps.step7.overrideHint")}
            </p>
            <div className="space-y-2">
              <Label htmlFor="wizard-schedule-dose" className="text-sm">
                {t("medications.wizard.steps.step7.doseOverrideLabel")}
              </Label>
              <Input
                id="wizard-schedule-dose"
                type="text"
                value={payload.scheduleDose}
                onChange={(e) => applyPartial({ scheduleDose: e.target.value })}
                placeholder={t(
                  "medications.wizard.steps.step7.doseOverridePlaceholder",
                )}
                maxLength={50}
                autoComplete="off"
              />
            </div>
            {!isUnmeasuredDose(payload.doseUnit) && (
              <div className="space-y-2">
                <Label id="wizard-schedule-units-label" className="text-sm">
                  {t("medications.wizard.steps.step7.unitsOverrideLabel")}
                </Label>
                <UnitsPerDoseField
                  value={payload.scheduleUnitsPerDose}
                  onChange={(next) =>
                    applyPartial({ scheduleUnitsPerDose: next })
                  }
                  labelId="wizard-schedule-units-label"
                  inputId="wizard-schedule-units-other"
                  dataSlot="wizard-schedule-units"
                  inherit={{
                    label: t(
                      "medications.wizard.steps.step7.unitsOverrideInherit",
                    ),
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
