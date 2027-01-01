"use client";

/**
 * The person's own rating of a night: five faces, best on the left, the
 * mood sheet's faces in the same order, except the lowest level, which is
 * tired rather than angry. One tap saves
 * (`PUT /api/sleep/rating`); tapping the chosen face again keeps it. No
 * words on the faces: each face carries its level as its
 * accessible name and tooltip, and the night card says the chosen one in
 * words beside its heading.
 *
 * Two places use it, both from the same server fields: the night card of
 * the sleep page (`SleepNightCard`, any night stepped to) and the sheet the
 * start page's `sleep_rating` ask opens (`TodayAsks`).
 */
import { useId } from "react";
import { TOASTS_ERROR } from "@/lib/api/mutation-feedback";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import {
  Annoyed,
  Frown,
  Laugh,
  Meh,
  Smile,
  type LucideIcon,
} from "lucide-react";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { useRovingRadioGroup } from "@/hooks/use-roving-radio-group";
import { apiPut } from "@/lib/api/api-fetch";
import { useTranslations } from "@/lib/i18n/context";
import { metricName } from "@/lib/measurements/type-label-keys";
import { queryKeys } from "@/lib/query-keys";
import {
  SLEEP_RATING_LEVELS,
  sleepRatingLabelKey,
} from "@/lib/sleep/rating-levels";
import { cn } from "@/lib/utils";

/** The face each level wears, 5 (very good) to 1 (very poor). */
const FACE_BY_LEVEL: Record<number, LucideIcon> = {
  5: Laugh,
  4: Smile,
  3: Meh,
  2: Frown,
  // A bad night leaves one worn out, not angry: the mood scale's lowest face
  // (Angry) does not fit.
  1: Annoyed,
};

/** Saves a night's rating and refreshes what shows it or asks for it. */
export function useSaveSleepRating(onSaved?: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    // One after the other, so the last face tapped is the one that stays.
    scope: { id: "sleep-rating" },
    meta: TOASTS_ERROR,
    mutationFn: (vars: { date: string; rating: number }) =>
      apiPut("/api/sleep/rating", vars),
    onSuccess: (_data, vars) => {
      // The night stepped to and the opening night (which may be the same).
      void queryClient.invalidateQueries({
        queryKey: queryKeys.sleepNight(vars.date),
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.sleepNight() });
      // The sleep page holds no digest: the start page's ask must go even
      // while its query is inactive.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.dailyDigest(),
        refetchType: "all",
      });
      onSaved?.();
    },
  });
}

export function SleepRatingFaces({
  value,
  onSelect,
  disabled,
  labelledBy,
  label,
}: {
  value: number | null;
  onSelect: (rating: number) => void;
  disabled?: boolean;
  /** The id of the visible text naming the night, when there is one. */
  labelledBy?: string;
  /** The group's accessible name when nothing visible names it. */
  label?: string;
}) {
  const { t } = useTranslations();
  const selectedIndex = SLEEP_RATING_LEVELS.findIndex((l) => l === value);
  const { getRadioProps } = useRovingRadioGroup({
    count: SLEEP_RATING_LEVELS.length,
    selectedIndex,
    onSelect: (index) => onSelect(SLEEP_RATING_LEVELS[index]!),
  });
  return (
    <div
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : label}
      data-slot="sleep-rating"
      data-rating={value ?? undefined}
      className="grid grid-cols-5 gap-1.5 sm:gap-2"
    >
      {SLEEP_RATING_LEVELS.map((level, index) => {
        const selected = value === level;
        const Face = FACE_BY_LEVEL[level]!;
        const name = t(sleepRatingLabelKey(level));
        return (
          <button
            key={level}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={name}
            title={name}
            disabled={disabled}
            data-slot="sleep-rating-face"
            data-level={level}
            onClick={() => onSelect(level)}
            {...getRadioProps(index)}
            className={cn(
              "flex h-11 items-center justify-center rounded-xl border transition-colors disabled:opacity-60",
              selected
                ? "border-primary bg-primary/15 text-primary"
                : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
          >
            <Face className="size-6" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

/**
 * The rating row of the night card: under a hairline across the card, the
 * heading and the five faces of the night shown. A tap shows at once and saves; a failed
 * save falls back to the stored rating. Absent where the reader may not
 * write the record's measurements; a stored rating only shows where they may
 * add but not change.
 */
export function SleepNightRating({
  night,
  rating,
}: {
  night: string;
  rating: number | null;
}) {
  const { t } = useTranslations();
  const { canWriteDomain, canManageDomain } = useRecordCapabilities();
  const save = useSaveSleepRating();
  const headingId = useId();
  if (!canWriteDomain("measurements")) return null;
  const shown =
    save.isPending && save.variables?.date === night
      ? save.variables.rating
      : rating;
  const chosen = SLEEP_RATING_LEVELS.find((level) => level === shown);
  return (
    <div
      data-slot="sleep-night-rating"
      className="border-border/70 -mx-4 mt-4 border-t px-4 pt-4 md:-mx-6 md:px-6"
    >
      <div className="mb-2 flex items-baseline justify-between gap-3 text-sm">
        <p id={headingId} className="font-medium">
          {metricName("SLEEP_QUALITY_SELF", t).short}
        </p>
        {chosen === undefined ? null : (
          <p data-slot="sleep-rating-word">{t(sleepRatingLabelKey(chosen))}</p>
        )}
      </div>
      <SleepRatingFaces
        value={shown}
        labelledBy={headingId}
        disabled={rating !== null && !canManageDomain("measurements")}
        onSelect={(value) => {
          if (value !== shown) save.mutate({ date: night, rating: value });
        }}
      />
    </div>
  );
}
