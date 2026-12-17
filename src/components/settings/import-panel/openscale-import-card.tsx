"use client";

import { useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Scale } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FilePicker } from "@/components/ui/file-picker";
import { Label } from "@/components/ui/label";
import { ListItem } from "@/components/ui/list-row";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { apiFetch, ApiError } from "@/lib/api/api-fetch";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { readHead, type FileHead } from "@/lib/import/csv-mapping";
import {
  invalidateKeys,
  measurementDependentKeys,
  refetchInactiveDailyReads,
} from "@/lib/query-keys";
import type { RecordImportResult } from "@/lib/validations/record-import";

import { FileHeadTable } from "./daylio-import-card";
import {
  CHOOSE_BUTTON_CLASS,
  SourceIcon,
  useOpenOnAnchor,
} from "./import-card-shell";
import { RecordImportOutcome } from "./record-import-outcome";

const HEAD_BYTES = 64 * 1024;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const ANCHOR = "import-openscale-csv";

/**
 * Settings > Export & Import: an openScale CSV export. The Daylio sheet's
 * steps without a mapping: the file's dates and numbers have one shape each,
 * and the check lists what every value column becomes.
 */
export function OpenscaleImportSource() {
  const { t } = useTranslations();
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState(0);
  const start = () => {
    setSession((n) => n + 1);
    setOpen(true);
  };
  useOpenOnAnchor(ANCHOR, start);
  return (
    <>
      <ListItem
        id="import-openscale-csv"
        className="scroll-mt-28"
        data-testid="import-card-openscale-csv"
        icon={<SourceIcon icon={Scale} />}
        title={t("recordImport.row.openscale")}
        meta={t("recordImport.openscale.rowMeta")}
        onSelect={start}
        trailing={
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={CHOOSE_BUTTON_CLASS}
            data-slot="record-import-open-openscale"
            onClick={start}
          >
            {t("settings.sections.export.import.pickerChoose")}
          </Button>
        }
      />
      {open ? (
        <OpenscaleImportSheet
          key={session}
          onOpenChange={(next) => !next && setOpen(false)}
        />
      ) : null}
    </>
  );
}

function OpenscaleImportSheet({
  onOpenChange,
}: {
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const queryClient = useQueryClient();
  const fileId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [head, setHead] = useState<FileHead | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [check, setCheck] = useState<RecordImportResult | null>(null);
  const [done, setDone] = useState<RecordImportResult | null>(null);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0] ?? null;
    e.target.value = "";
    setCheck(null);
    setDone(null);
    setError(null);
    if (!picked) return;
    if (picked.size > MAX_FILE_BYTES) {
      setError(t("recordImport.error.tooLarge"));
      return;
    }
    setFile(picked);
    setHead(readHead(await picked.slice(0, HEAD_BYTES).text()));
  }

  async function send(dryRun: boolean) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const result = await apiFetch<RecordImportResult>(
        `/api/import/openscale-csv?dryRun=${dryRun ? 1 : 0}`,
        {
          method: "POST",
          headers: { "content-type": "text/csv" },
          body: file,
          signal: AbortSignal.timeout(5 * 60_000),
        },
      );
      if (dryRun) setCheck(result);
      else {
        setDone(result);
        void invalidateKeys(queryClient, measurementDependentKeys);
        void refetchInactiveDailyReads(queryClient);
      }
    } catch (err) {
      const status = err instanceof ApiError ? err.status : 0;
      setError(
        status === 429
          ? t("recordImport.error.rateLimited")
          : status === 413
            ? t("recordImport.error.tooLarge")
            : status === 422
              ? t("recordImport.error.invalid")
              : t("recordImport.error.failed"),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveSheet
      open
      onOpenChange={onOpenChange}
      title={t("recordImport.sheetTitle.openscale")}
      footer={
        done ? null : (
          <>
            <Button
              type="button"
              variant="outline"
              disabled={!file || busy}
              data-slot="record-import-check"
              onClick={() => send(true)}
            >
              {t("recordImport.check")}
            </Button>
            <Button
              type="button"
              disabled={!check || busy || check.inserted === 0}
              data-slot="record-import-run"
              onClick={() => send(false)}
            >
              {check
                ? t("recordImport.run", { count: fmt.integer(check.inserted) })
                : t("recordImport.runIdle")}
            </Button>
          </>
        )
      }
    >
      <div
        className="space-y-4"
        data-slot="record-import-sheet"
        data-kind="openscale"
      >
        <Label htmlFor={fileId} className="sr-only">
          {t("recordImport.file")}
        </Label>
        <FilePicker
          id={fileId}
          accept=".csv,text/csv,text/plain"
          data-slot="record-import-file"
          onChange={onFile}
          fileName={file?.name ?? null}
        />
        {head ? <FileHeadTable head={head} /> : null}
        {error ? (
          <p
            role="alert"
            className="text-destructive text-sm"
            data-slot="record-import-error"
          >
            {error}
          </p>
        ) : null}
        {(done ?? check) ? (
          <RecordImportOutcome result={(done ?? check)!} done={done !== null} />
        ) : null}
      </div>
    </ResponsiveSheet>
  );
}
