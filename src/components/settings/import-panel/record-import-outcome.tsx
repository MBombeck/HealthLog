"use client";

import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { expectedRangeText } from "@/lib/measurements/expected-range-text";
import { metricName } from "@/lib/measurements/type-label-keys";
import { translateOrNull } from "@/lib/i18n/translate-code";
import type { ModuleKey } from "@/lib/modules/registry";
import type { RecordImportResult } from "@/lib/validations/record-import";
import { AreaOffRows } from "@/components/layout/area-off-rows";

/**
 * What a spreadsheet import's check or run reports, shared by the lab,
 * medication, Daylio and openScale sheets: the one-line summary, the names the
 * file met or created (markers; mood tags and custom metrics; the columns
 * imported and not imported), and the refused rows by line with their reason.
 */
export function RecordImportOutcome({
  result,
  done,
}: {
  result: RecordImportResult;
  done: boolean;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const area: ModuleKey[] = result.markers
    ? ["labs"]
    : result.daylio
      ? ["mood"]
      : result.openscale
        ? []
        : ["medications"];
  const lists: Array<[string, string[]]> = [];
  if (result.markers) {
    lists.push(
      [
        t("recordImport.markersMatched"),
        result.markers.matched.map((m) =>
          m.name === m.marker ? m.name : `${m.name} (${m.marker})`,
        ),
      ],
      [t("recordImport.markersCreated"), result.markers.created],
    );
  }
  if (result.daylio) {
    lists.push(
      [t("recordImport.daylio.tagsMatched"), result.daylio.tags.matched],
      [t("recordImport.daylio.tagsCreated"), result.daylio.tags.created],
      [t("recordImport.daylio.metricsMatched"), result.daylio.metrics.matched],
      [t("recordImport.daylio.metricsCreated"), result.daylio.metrics.created],
    );
  }
  if (result.openscale) {
    const columns = result.openscale.columns;
    lists.push(
      [
        t("recordImport.openscale.imported"),
        columns.flatMap((c) =>
          c.type ? [`${c.column} (${metricName(c.type, t).full})`] : [],
        ),
      ],
      [
        t("recordImport.openscale.notImported"),
        columns.flatMap((c) =>
          c.skip === "bone_percent"
            ? [`${c.column} (${t("recordImport.openscale.bonePercent")})`]
            : c.skip
              ? [c.column]
              : [],
        ),
      ],
    );
  }
  // A mapped field of the sheet, or the metric an openScale value is for.
  const fieldName = (field: string) =>
    translateOrNull(t, `recordImport.field.${field}`) ??
    metricName(field, t).full;
  const shown = lists.filter(([, names]) => names.length > 0);

  return (
    <div
      className="space-y-3"
      data-slot={done ? "record-import-done" : "record-import-checked"}
      aria-live="polite"
    >
      <p className="text-sm font-medium">
        {done
          ? t("recordImport.summaryDone", {
              inserted: fmt.integer(result.inserted),
              duplicates: fmt.integer(result.duplicates),
              failed: fmt.integer(result.failed),
            })
          : t("recordImport.summaryCheck", {
              rows: fmt.integer(result.rows),
              inserted: fmt.integer(result.inserted),
              duplicates: fmt.integer(result.duplicates),
              failed: fmt.integer(result.failed),
            })}
        {result.skippedValues > 0
          ? ` ${t("recordImport.skippedValues", { count: fmt.integer(result.skippedValues) })}`
          : null}
      </p>
      {shown.length > 0 ? (
        <div className="text-xs" data-slot="record-import-markers">
          {shown.map(([label, names]) => (
            <p key={label}>
              <span className="text-muted-foreground">{label} </span>
              {names.join(", ")}
            </p>
          ))}
        </div>
      ) : null}
      {result.errors.length > 0 ? (
        <ul
          className="max-h-48 divide-y overflow-y-auto overscroll-contain rounded-lg border text-xs"
          data-slot="record-import-errors"
        >
          {result.errors.map((e, i) => (
            <li
              key={`${e.line}-${i}`}
              className="flex gap-3 p-2"
              data-slot="record-import-error-row"
            >
              <span className="text-muted-foreground shrink-0 tabular-nums">
                {t("recordImport.line", { line: fmt.integer(e.line) })}
              </span>
              <span>
                {e.expected
                  ? expectedRangeText(e.expected, t, fmt)
                  : t(`recordImport.reason.${e.reason}`)}
                {e.field ? ` (${fieldName(e.field)})` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {result.errorsTruncated ? (
        <p className="text-muted-foreground text-xs">
          {t("recordImport.errorsTruncated")}
        </p>
      ) : null}
      {done && result.inserted > 0 ? (
        <AreaOffRows
          modules={area}
          types={result.openscale?.columns.flatMap((c) => c.type ?? [])}
        />
      ) : null}
    </div>
  );
}
