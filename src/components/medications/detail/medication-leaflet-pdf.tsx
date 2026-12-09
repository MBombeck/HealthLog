"use client";

/**
 * The leaflet as a PDF in the vault, filed against its medication, so it is
 * there offline and in the doctor report. The person saves the PDF from the
 * registry page the search opened and picks it here; the browser uploads it.
 * The server never talks to the registry.
 */
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { uploadToVault } from "@/components/documents/vault-upload";
import { FileInput } from "@/components/ui/file-picker";
import { InlineAction } from "@/components/ui/inline-action";
import { apiPost } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import {
  invalidateKeys,
  invalidateMedicationReads,
  queryKeys,
} from "@/lib/query-keys";

/**
 * Upload the PDF and file it against the medication; the document's id. A
 * file the vault already holds is filed rather than stored twice.
 */
export async function fileLeafletPdf(
  file: File,
  medicationId: string,
  title: string,
): Promise<string> {
  const result = await uploadToVault(file, { kind: "OTHER", title });
  const id = result.ok ? result.document.id : result.existingId;
  if (!id) throw new Error("The vault refused the leaflet.");
  await apiPost(`/api/medications/${encodeURIComponent(medicationId)}/links`, {
    targetKind: "document",
    targetIds: [id],
  });
  return id;
}

export function LeafletPdfAction({
  medicationId,
  name,
}: {
  medicationId: string;
  name: string;
}) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function save(file: File) {
    setBusy(true);
    try {
      await fileLeafletPdf(
        file,
        medicationId,
        `${t("medications.leaflet.title")}: ${name}`,
      );
      await Promise.all([
        invalidateMedicationReads(queryClient),
        invalidateKeys(queryClient, [queryKeys.documents()]),
      ]);
      toastWrittenOutcome("success", t("medications.leaflet.pdfSaved"));
    } catch (failure) {
      showErrorToast(t("medications.leaflet.pdfError"), { cause: failure });
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <>
      <FileInput
        ref={input}
        accept="application/pdf"
        tabIndex={-1}
        aria-label={t("medications.leaflet.savePdf")}
        data-slot="medication-leaflet-pdf-input"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void save(file);
        }}
      />
      <InlineAction
        tone="muted"
        disabled={busy}
        onClick={() => input.current?.click()}
        data-slot="medication-leaflet-pdf"
      >
        {t("medications.leaflet.savePdf")}
      </InlineAction>
    </>
  );
}
