"use client";

import { useFormatters, useTranslations } from "@/lib/i18n/context";
import type { RecordImportResult } from "@/lib/validations/record-import";

/**
 * What a spreadsheet import's check or run reports, shared by the lab,
 * medication and Daylio sheets: the one-line summary, the names the file met
 * or created (markers; mood tags and custom metrics), and the refused rows by
 * line with their reason.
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
      [t("recordImport.daylio.tagsOverLimit"), result.daylio.tags.overLimit],
      [t("recordImport.daylio.metricsMatched"), result.daylio.metrics.matched],
      [t("recordImport.daylio.metricsCreated"), result.daylio.metrics.created],
    );
  }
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
          {result.errors.map((e) => (
            <li
              key={`${e.line}-${e.reason}`}
              className="flex gap-3 p-2"
              data-slot="record-import-error-row"
            >
              <span className="text-muted-foreground shrink-0 tabular-nums">
                {t("recordImport.line", { line: fmt.integer(e.line) })}
              </span>
              <span>
                {t(`recordImport.reason.${e.reason}`)}
                {e.field ? ` (${t(`recordImport.field.${e.field}`)})` : ""}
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
    </div>
  );
}
