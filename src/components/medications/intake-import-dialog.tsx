"use client";

/**
 * v1.5.5 D-3 §10 invariant 19 — `IntakeImportDialog` lifted out of
 * `src/app/medications/page.tsx` so the detail-page intake-history
 * header can mount it as the only CSV-import affordance. The list
 * page previously owned the only mount + the per-card kebab triggered
 * `setImportMedId(id)`. v1.5.5 retires the per-card trigger; the
 * detail page is the only surface that opens the dialog, and the
 * intake-history preview owns the trigger so the import lives next to
 * the table it changes.
 *
 * The contract is preserved verbatim from the v1.5.4 list-page copy
 * so the integration test surface stays familiar: open via
 * `medicationId` going non-null, close via `onClose`. The dialog
 * resets every transient piece of state on close so the next open
 * never picks up the previous session's text.
 */

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, RotateCcw, Upload } from "lucide-react";

import {
  IntakeImportResultView,
  type IntakeImportResultState,
} from "@/components/medications/intake-import-result";

import { ActionMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useTranslations } from "@/lib/i18n/context";
import { invalidateMedicationReads } from "@/lib/query-keys";
import { apiPost } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import { waitForMedicationIntakeImport } from "@/lib/medications/intake-import-poll";
import { FilePicker } from "@/components/ui/file-picker";

export interface IntakeImportDialogProps {
  medicationId: string | null;
  onClose: () => void;
}

export function IntakeImportDialog({
  medicationId,
  onClose,
}: IntakeImportDialogProps) {
  const { t } = useTranslations();
  const [jsonText, setJsonText] = useState("");
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<IntakeImportResultState | null>(null);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);
  /** An earlier version stored this list's doses at other times. */
  const [confirmRepeat, setConfirmRepeat] = useState(false);
  const queryClient = useQueryClient();

  function resetImportForm() {
    setJsonText("");
    setResult(null);
    setSelectedFileName(null);
    setFileInputKey((prev) => prev + 1);
  }

  function handleClose() {
    resetImportForm();
    onClose();
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    setResult(null);

    try {
      const content = await file.text();
      JSON.parse(content);
      setJsonText(content);
      setSelectedFileName(file.name);
      // A readable file is a step, not an import. It says so in neutral tone —
      // the success affordance belongs to a run that actually wrote rows.
      setResult({
        kind: "notice",
        tone: "info",
        text: t("medications.importFileLoaded", { name: file.name }),
      });
    } catch {
      setResult({
        kind: "notice",
        tone: "error",
        text: t("medications.importInvalidJson"),
      });
    }
  }

  async function handleImport(confirmed = false) {
    if (!medicationId || !jsonText.trim()) return;
    setImporting(true);
    setResult(null);

    try {
      let data = JSON.parse(jsonText.trim());
      // Support both array and object-with-array
      if (!Array.isArray(data)) {
        const arrKey = Object.keys(data).find((k) => Array.isArray(data[k]));
        if (arrKey) data = data[arrKey];
        else throw new Error(t("medications.importNoArray"));
      }

      try {
        const url = `/api/medications/${medicationId}/intake/import`;
        if (!confirmed) {
          const check = await apiPost<{ repeatsEarlierImport: boolean }>(
            `${url}?dryRun=1`,
            data,
          );
          if (check.repeatsEarlierImport) {
            setConfirmRepeat(true);
            return;
          }
        }
        const kickoff = await apiPost<{
          jobId: string;
          status: "queued";
          statusUrl: string;
        }>(url, data);
        const d = await waitForMedicationIntakeImport(kickoff.statusUrl);
        setResult({
          kind: "outcome",
          imported: d.imported,
          skipped: d.skipped,
          skipReasons: d.skipReasons,
        });
        // An import can land today-dated doses, so clear the Today hero +
        // dashboard through the blessed helper (they are unmounted behind the
        // import dialog on the detail page).
        void invalidateMedicationReads(queryClient);
      } catch (err) {
        // A refusal reads through the API catalogue; a failed job's reason is
        // the worker's English, so it reads as the plain failure.
        setResult({
          kind: "notice",
          tone: "error",
          text: localizedApiError(err, t, "medications.importFailed"),
        });
      }
    } catch (err) {
      setResult({
        kind: "notice",
        tone: "error",
        text:
          err instanceof SyntaxError
            ? t("medications.importInvalidFormat")
            : (err as Error).message || t("medications.importFailed"),
      });
    } finally {
      setImporting(false);
    }
  }

  return (
    <ResponsiveSheet
      open={!!medicationId}
      onOpenChange={() => handleClose()}
      title={t("medications.importIntakes")}
      contentWidth="lg"
      footer={
        <>
          <ActionMenu disabled={importing}>
            <DropdownMenuItem onClick={resetImportForm}>
              <RotateCcw className="mr-2 h-4 w-4" />
              {t("common.reset")}
            </DropdownMenuItem>
          </ActionMenu>
          <Button variant="outline" onClick={handleClose} disabled={importing}>
            {t("common.cancel")}
          </Button>
          <Button
            onClick={() => handleImport()}
            disabled={importing || !jsonText.trim()}
            aria-busy={importing || undefined}
          >
            {importing ? (
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <Upload className="h-4 w-4" />
            )}
            {t("common.import")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-muted-foreground text-sm">
          {t("medications.importDescription")}
        </p>
        <div className="space-y-2">
          <Label htmlFor="intake-import-file" className="text-xs font-medium">
            {t("medications.importUploadFile")}
          </Label>
          <FilePicker
            key={fileInputKey}
            id="intake-import-file"
            accept="application/json,.json"
            onChange={handleFileSelect}
            fileName={selectedFileName}
          />
        </div>
        <pre className="bg-muted text-muted-foreground rounded-lg p-3 text-xs">
          {`[
  {"datum": "2026-02-14", "uhrzeit": "10:27:43"},
  {"datum": "2026-02-14", "uhrzeit": "23:33:42"}
]`}
        </pre>
        <Textarea
          value={jsonText}
          onChange={(e) => setJsonText(e.target.value)}
          placeholder={t("medications.importPaste")}
          rows={8}
          // Bulk paste of a whole export: a fixed box, or the dialog's
          // buttons end up a file's length below.
          grow={false}
          autoCapitalize="none"
          spellCheck={false}
          className="font-mono"
        />
        <div role="status" aria-live="polite">
          {result && <IntakeImportResultView result={result} />}
        </div>
      </div>
      <ConfirmDialog
        open={confirmRepeat}
        onOpenChange={setConfirmRepeat}
        title={t("medications.import.repeatTitle")}
        body={t("medications.import.repeatWarning")}
        confirmLabel={t("common.import")}
        onConfirm={() => handleImport(true)}
      />
    </ResponsiveSheet>
  );
}
