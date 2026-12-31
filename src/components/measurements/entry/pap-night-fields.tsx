"use client";

import { localDateTimeValue } from "@/components/day/prefill";
import { DateField } from "@/components/ui/date-field";
import { FieldGroup } from "@/components/ui/field-group";
import { Input } from "@/components/ui/input";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { useZoneNote } from "@/components/ui/use-zone-note";
import { useTranslations } from "@/lib/i18n/context";
import { formatDurationMinutes } from "@/lib/i18n/duration";
import { parseDurationEntry } from "@/lib/measurements/parse-duration";
import { MEASUREMENT_TYPE_LABEL_KEYS } from "@/lib/measurements/type-label-keys";

import { DurationReadAs } from "../duration-read-as";
import { formatMeasurementSource } from "../list/list-model";
import { UnitName } from "../measurement-form-parts";
import { papUnit, type PapNightEntry } from "./use-pap-night-entry";

/** The id of a figure's field, for the focus after "Next value". */
export const papFieldId = (type: string) => `night-${type}`;

type Field = PapNightEntry["fields"][number];

/**
 * One night of a sleep apnea device: the day the person woke up and the four
 * figures, each of which may stay empty. The date leads because it decides
 * what the fields open with.
 */
export function PapNightFields({
  night,
  focusType,
  autoFocus,
  invalid,
  describedBy,
}: {
  night: PapNightEntry;
  /** The figure that was picked in the type list takes the focus. */
  focusType: string;
  autoFocus: boolean;
  invalid: boolean;
  describedBy?: string;
}) {
  const { t } = useTranslations();
  const { failed } = night;
  // As under every date-time field: names the zone when it is not the
  // device's, which decides whether "today" is still yesterday there.
  const zone = night.timeZone ?? "UTC";
  const zoneNote = useZoneNote(localDateTimeValue(zone, night.date), zone);
  return (
    <>
      <FieldGroup htmlFor="night-date" label={t("measurements.papWokeOn")}>
        <DateField
          id="night-date"
          value={night.date}
          onChange={night.setDate}
          max={night.today}
          required
          aria-label={t("measurements.papWokeOn")}
          aria-invalid={invalid || undefined}
          aria-describedby={
            [zoneNote ? "night-date-zone" : null, describedBy]
              .filter(Boolean)
              .join(" ") || undefined
          }
        />
        {night.timeZone && zoneNote ? (
          <p id="night-date-zone" className="text-muted-foreground text-xs">
            {zoneNote}
          </p>
        ) : null}
      </FieldGroup>

      {failed ? (
        <QueryErrorRow
          inset
          error={failed.error}
          onRetry={() => void failed.refetch()}
        />
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        {night.fields.map((field) => {
          const id = papFieldId(field.type);
          const hint = fieldHint(field, t);
          return (
            <FieldGroup
              key={field.type}
              htmlFor={id}
              labelClassName="flex items-baseline gap-1"
              label={
                <UnitName
                  name={t(MEASUREMENT_TYPE_LABEL_KEYS[field.type])}
                  unit={papUnit(field.type, t)}
                />
              }
              error={field.error}
            >
              <Input
                id={id}
                // "7:30" and "7h 30m" need letters and a colon.
                inputMode={field.type === "PAP_USAGE" ? "text" : "decimal"}
                enterKeyHint="next"
                value={field.text}
                // Lets the sheet tell a stored value from a typed one.
                data-seed={field.seed}
                onChange={(e) => night.setText(field.type, e.target.value)}
                autoFocus={autoFocus && field.type === focusType}
                disabled={field.locked}
                aria-invalid={invalid || !!field.error || undefined}
                aria-describedby={
                  [
                    field.error ? `${id}-error` : null,
                    hint ? `${id}-hint` : null,
                    describedBy,
                  ]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
              />
              {hint ? (
                <p id={`${id}-hint`} className="text-muted-foreground text-xs">
                  {hint}
                </p>
              ) : null}
            </FieldGroup>
          );
        })}
      </div>
    </>
  );
}

/**
 * The line under a figure, only when there is something to know: how a typed
 * duration was read, the stored value a typed one takes over from or a
 * cleared field leaves in place, and the source of a value nobody typed in.
 */
function fieldHint(
  { type, stored, text, seed, locked }: Field,
  t: ReturnType<typeof useTranslations>["t"],
) {
  if (locked) return null;
  const untouched = text === seed;
  const source =
    stored && stored.source !== "MANUAL"
      ? formatMeasurementSource(stored.source, t)
      : null;
  if (untouched) return source;
  const read = type === "PAP_USAGE" ? parseDurationEntry(text, "h") : null;
  const value = !stored
    ? null
    : type === "PAP_USAGE"
      ? formatDurationMinutes(stored.value, t)
      : `${seed} ${papUnit(type, t)}`;
  return (
    <>
      {read?.ok ? <DurationReadAs minutes={read.minutes} /> : null}
      {read?.ok && value ? <br /> : null}
      {value
        ? t(
            text.trim() === ""
              ? "measurements.papKept"
              : "measurements.papStored",
            { value: source ? `${value} (${source})` : value },
          )
        : null}
    </>
  );
}
