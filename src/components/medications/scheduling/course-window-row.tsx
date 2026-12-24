"use client";

/**
 * v1.5.0 — CourseWindowRow component.
 *
 * Two-field row: `startsOn` (date picker, defaults to today on the
 * parent side) + `endsOn` (date picker with a "No end date" Switch).
 *
 * When `lockEndsToStart` is true (one-shot context), both pickers
 * show the start date and the second is read-only with a "(one-time
 * dose)" caption. The caller's own `endsOn` is left alone, so a change of
 * mind back to a recurring plan finds the end the person had chosen.
 *
 * Validation: `endsOn >= startsOn`. When violated the component
 * renders an error caption below the row; the form layer enforces
 * submission.
 *
 * i18n keys consumed (namespace `medications.scheduling.courseWindow.*`):
 *
 *   .startsOn.label        — "Starts on"
 *   .endsOn.label          — "Ends on"
 *   .noEndDate             — "No end date"
 *   .oneShotCaption        — "(one-time dose)"
 *   .invalidRange          — "End date must be on or after start"
 */

import { useCallback, useId, useMemo } from "react";

import { DateField } from "@/components/ui/date-field";
import { Label } from "@/components/ui/label";
import { SwitchRow } from "@/components/ui/switch-row";
import { useTranslations } from "@/lib/i18n/context";

export interface CourseWindowRowProps {
  startsOn: Date | null;
  endsOn: Date | null;
  onChange: (next: { startsOn: Date | null; endsOn: Date | null }) => void;
  /** When true, the end shows the start (one-shot case); `endsOn` is kept. */
  lockEndsToStart?: boolean;
  disabled?: boolean;
  /** Translation namespace prefix. */
  i18nPrefix?: string;
}

// ────────────────────────────────────────────────────────────────────
// Pure helpers — exported for unit tests
// ────────────────────────────────────────────────────────────────────

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Convert a Date to an ISO YYYY-MM-DD wall-clock string (UTC day). */
export function dateToIsoString(d: Date | null): string {
  if (!d) return "";
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Parse YYYY-MM-DD → UTC midnight Date, or null. */
export function isoStringToDate(s: string): Date | null {
  if (!ISO_DATE_RE.test(s)) return null;
  const [y, m, d] = s.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
}

/** Validate that endsOn ≥ startsOn (both Date or null). */
export function isRangeValid(
  startsOn: Date | null,
  endsOn: Date | null,
): boolean {
  if (!startsOn || !endsOn) return true;
  return endsOn.getTime() >= startsOn.getTime();
}

// ────────────────────────────────────────────────────────────────────
// Component
// ────────────────────────────────────────────────────────────────────

export function CourseWindowRow({
  startsOn,
  endsOn,
  onChange,
  lockEndsToStart = false,
  disabled = false,
  i18nPrefix = "medications.scheduling.courseWindow",
}: CourseWindowRowProps) {
  const { t } = useTranslations();
  const startId = useId();
  const endId = useId();

  const startsIso = useMemo(() => dateToIsoString(startsOn), [startsOn]);
  const endsIso = useMemo(
    () => dateToIsoString(lockEndsToStart ? startsOn : endsOn),
    [endsOn, lockEndsToStart, startsOn],
  );
  const noEndDate = endsOn === null && !lockEndsToStart;
  const valid = useMemo(
    () => lockEndsToStart || isRangeValid(startsOn, endsOn),
    [endsOn, lockEndsToStart, startsOn],
  );

  const onStartsChange = useCallback(
    (iso: string) => {
      onChange({ startsOn: isoStringToDate(iso), endsOn });
    },
    [endsOn, onChange],
  );

  const onEndsChange = useCallback(
    (iso: string) => {
      const next = isoStringToDate(iso);
      onChange({ startsOn, endsOn: next });
    },
    [onChange, startsOn],
  );

  const onNoEndToggle = useCallback(
    (checked: boolean) => {
      // Switch "on" = no end date (endsOn = null). "Off" = require a
      // value; default to startsOn so the date input is editable but
      // doesn't render empty.
      if (checked) onChange({ startsOn, endsOn: null });
      else onChange({ startsOn, endsOn: startsOn });
    },
    [onChange, startsOn],
  );

  return (
    <div className="space-y-3" data-slot="course-window-row">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        {/* startsOn */}
        <div className="flex-1 space-y-2">
          <Label htmlFor={startId} className="text-sm">
            {t(`${i18nPrefix}.startsOn.label`)}
          </Label>
          <DateField
            id={startId}
            value={startsIso}
            disabled={disabled}
            onChange={onStartsChange}
            className="w-full"
            aria-label={t(`${i18nPrefix}.startsOn.label`)}
            data-slot="course-window-starts"
            data-testid="course-window-starts-field"
          />
        </div>

        {/* endsOn */}
        <div className="flex-1 space-y-2">
          <Label htmlFor={endId} className="text-sm">
            {t(`${i18nPrefix}.endsOn.label`)}
          </Label>
          <DateField
            id={endId}
            value={endsIso}
            disabled={disabled || noEndDate || lockEndsToStart}
            onChange={onEndsChange}
            className="w-full"
            aria-label={t(`${i18nPrefix}.endsOn.label`)}
            aria-invalid={!valid || undefined}
            data-slot="course-window-ends"
            data-testid="course-window-ends-field"
          />
          {lockEndsToStart && (
            <p
              className="text-muted-foreground text-xs"
              data-slot="course-window-oneshot-caption"
            >
              {t(`${i18nPrefix}.oneShotCaption`)}
            </p>
          )}
        </div>

        {/* No end date switch — hidden when locked to start. */}
        {!lockEndsToStart && (
          <SwitchRow
            className="min-h-11 pb-1"
            label={t(`${i18nPrefix}.noEndDate`)}
            id={`${endId}-no-end`}
            checked={noEndDate}
            disabled={disabled}
            onCheckedChange={onNoEndToggle}
            data-slot="course-window-no-end"
          />
        )}
      </div>

      {!valid && (
        <p
          className="text-destructive text-sm"
          role="alert"
          data-slot="course-window-error"
        >
          {t(`${i18nPrefix}.invalidRange`)}
        </p>
      )}
    </div>
  );
}
