"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Download, FileSpreadsheet, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n/context";
import { apiFetchRaw } from "@/lib/api/api-fetch";
import { isOpenscaleHeader } from "@/lib/import/openscale-layout";
import { invalidateAfterBulkWrite } from "@/lib/query-keys";
import type { RecordImportResult } from "@/lib/validations/record-import";

import { ImportSource } from "./import-card-shell";
import { ImportErrorLine, ImportPasteBody } from "./import-paste";
import { IMPORT_GUIDE_URL, OPENSCALE_LIVE_GUIDE_URL } from "./constants";
import { EXAMPLE_CSV } from "./import-examples";
import {
  CsvImportResultView,
  type CsvImportResult,
} from "./import-result-view";
import { RecordImportOutcome } from "./record-import-outcome";

function downloadExample() {
  const blob = new Blob([EXAMPLE_CSV], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "healthlog-import-example.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Measurements from a CSV file or pasted text, with a preview first. An
 * openScale export is known by its header and goes to its own route, which
 * reads its columns and units; its result is the spreadsheet imports' one.
 */
export function CsvImportSource() {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const [scale, setScale] = useState<{
    result: RecordImportResult;
    done: boolean;
  } | null>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CsvImportResult | null>(null);

  async function send(dryRun: boolean) {
    setError(null);
    setResult(null);
    setScale(null);
    if (text.trim().length === 0) {
      setError(t("settings.sections.export.import.csv.empty"));
      return;
    }
    setBusy(true);
    const openscale = isOpenscaleHeader(
      text.slice(0, text.indexOf("\n") >>> 0),
    );
    try {
      const res = await apiFetchRaw(
        openscale
          ? `/api/import/openscale-csv?dryRun=${dryRun ? 1 : 0}`
          : `/api/import/csv${dryRun ? "?dryRun=1" : ""}`,
        {
          method: "POST",
          headers: { "Content-Type": "text/csv" },
          credentials: "include",
          body: text,
        },
      );
      if (res.status === 429) {
        setError(t("settings.sections.export.import.csv.rateLimited"));
        return;
      }
      if (res.status === 413) {
        setError(t("settings.sections.export.import.csv.tooLarge"));
        return;
      }
      if (res.status === 422) {
        setError(t("settings.sections.export.import.csv.invalidPayload"));
        return;
      }
      if (!res.ok) {
        setError(t("settings.sections.export.import.csv.failed"));
        return;
      }
      const data = (await res.json()).data;
      if (openscale) {
        setScale({ result: data as RecordImportResult, done: !dryRun });
      } else setResult(data as CsvImportResult);
    } catch {
      setError(t("settings.sections.export.import.csv.failed"));
    } finally {
      if (!dryRun) void invalidateAfterBulkWrite(queryClient);
      setBusy(false);
    }
  }

  const disabled = busy || text.trim().length === 0;
  return (
    <ImportSource
      testId="import-card-csv"
      anchor="import-csv"
      icon={FileSpreadsheet}
      title={t("settings.sections.export.import.csv.title")}
      meta={t("settings.sections.export.import.csv.rowMeta")}
      status={busy ? "running" : error ? "failed" : null}
      open={open}
      onOpenChange={setOpen}
      chooseTestId="import-choose-csv"
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={() => void send(true)}
            data-testid="import-csv-preview"
          >
            {t("settings.sections.export.import.csv.preview")}
          </Button>
          <Button
            type="button"
            disabled={disabled}
            onClick={() => void send(false)}
            data-testid="import-action-csv"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
            ) : null}
            {t("settings.sections.export.import.csv.import")}
          </Button>
        </>
      }
    >
      <ImportPasteBody
        slug="csv"
        fileMeta={t("settings.sections.export.import.csv.fileMeta")}
        accept=".csv,text/csv"
        fileInputLabel={t("settings.sections.export.import.csv.fileInputLabel")}
        placeholder="type,value,unit,measuredAt,…"
        text={text}
        onTextChange={(next) => {
          setText(next);
          setError(null);
          setResult(null);
          setScale(null);
        }}
        onReadFailed={() =>
          setError(t("settings.sections.export.import.csv.readFailed"))
        }
        guideTitle={t("settings.sections.export.import.guideTitle")}
        guide={
          <>
            <p>{t("settings.sections.export.import.csv.schemaHint")}</p>
            <p>
              {/* The import guide lives on the external docs site; the app
                  itself serves no /docs tree. */}
              <a
                href={IMPORT_GUIDE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline underline-offset-2"
              >
                {t("settings.sections.export.import.csv.docsLink")}
              </a>
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={downloadExample}
              data-testid="import-csv-download-example"
            >
              <Download className="h-3.5 w-3.5" />
              {t("settings.sections.export.import.csv.downloadExample")}
            </Button>
          </>
        }
        status={
          <>
            {result && <CsvImportResultView result={result} />}
            {scale && (
              <>
                <RecordImportOutcome result={scale.result} done={scale.done} />
                <p className="text-sm">
                  <a
                    href={OPENSCALE_LIVE_GUIDE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-primary underline underline-offset-2"
                  >
                    {t("recordImport.openscale.live")}
                  </a>
                </p>
              </>
            )}
            {error && <ImportErrorLine>{error}</ImportErrorLine>}
          </>
        }
      />
    </ImportSource>
  );
}
