"use client";

/**
 * The exam's sheet: create and edit, one surface (#1672).
 *
 * Modality and day are the only required fields; Save is disabled until both
 * are there. The report and the pictures are vault documents: picked from the
 * vault through the shared link picker, or uploaded here, which files them in
 * the vault as kind `IMAGING` and selects them. Saving writes the links.
 *
 * A file uploaded here belongs to the form until it is saved. It is filed on
 * the form's day, so a day changed after the upload carries the file along
 * when the exam is saved; and a form discarded, or saved without the file,
 * takes it out of the vault again (an ordinary delete, so it waits in
 * Recently deleted like any other). A file that was already in the vault, or
 * that the exam linked before this sheet opened, is never touched: it is its
 * own record and keeps its own date, as a document linked to a visit or a
 * dose does.
 *
 * Delete sits behind the footer's "⋯" in edit mode. The caller decides who
 * may reach edit mode (MANAGE on the labs section) and create (WRITE); a
 * reader below MANAGE opens the same sheet read-only, so the conclusion, the
 * requesting doctor and the files are readable to everyone who may read.
 */
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { createPortal } from "react-dom";
import { Loader2, Trash2 } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ActionMenu } from "@/components/ui/action-menu";
import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { useTodayKey } from "@/components/day/use-today-key";
import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { apiDelete, apiPatch } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import { documentDependentKeys, invalidateKeys } from "@/lib/query-keys";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";

import {
  ImagingDocuments,
  ImagingDocumentsReadOnly,
} from "./imaging-documents";
import { ImagingFields, SIDE_NONE, type ImagingDraft } from "./imaging-fields";
import {
  useImagingMutations,
  type ImagingExam,
  type ImagingWriteBody,
} from "./use-imaging";

function draftFrom(exam: ImagingExam | null, today: string): ImagingDraft {
  return {
    modality: exam?.modality ?? "",
    day: exam ? exam.performedAt.slice(0, 10) : today,
    side: exam?.side ?? SIDE_NONE,
    bodyPart: exam?.bodyPart ?? "",
    facility: exam?.facility ?? "",
    requestingDoctor: exam?.requestingDoctor ?? "",
    conclusion: exam?.conclusion ?? "",
    documentIds: exam?.documents.map((d) => d.id) ?? [],
  };
}

/**
 * The write body. `documentIds` replaces the filed set, so it goes only when
 * the selection changed: a correction to the text leaves the filing alone.
 */
function bodyFrom(
  draft: ImagingDraft,
  seed: ImagingDraft,
): ImagingWriteBody | null {
  if (!draft.modality || !/^\d{4}-\d{2}-\d{2}$/.test(draft.day)) return null;
  const documentsChanged =
    JSON.stringify(draft.documentIds) !== JSON.stringify(seed.documentIds);
  return {
    modality: draft.modality,
    performedAt: draft.day,
    side: draft.side === SIDE_NONE ? null : draft.side,
    bodyPart: draft.bodyPart.trim() || null,
    facility: draft.facility.trim() || null,
    requestingDoctor: draft.requestingDoctor.trim() || null,
    conclusion: draft.conclusion.trim() || null,
    ...(documentsChanged ? { documentIds: draft.documentIds } : {}),
  };
}

const documentPath = (id: string) =>
  `/api/documents/inbound/${encodeURIComponent(id)}`;

/**
 * Settle the files uploaded in this sheet. `kept` are the ones the saved exam
 * links, moved to `day` when they were filed on another; every other upload
 * leaves the vault. Best effort: a file that cannot be moved or removed stays
 * where it is and the vault shows it.
 */
async function settleUploads(
  uploads: ReadonlyMap<string, string | null>,
  kept: readonly string[],
  day: string | null,
): Promise<boolean> {
  const writes: Promise<unknown>[] = [];
  for (const [id, filedOn] of uploads) {
    if (!kept.includes(id)) writes.push(apiDelete(documentPath(id)));
    else if (day && filedOn !== day) {
      writes.push(apiPatch(documentPath(id), { documentDate: day }));
    }
  }
  if (writes.length === 0) return false;
  await Promise.allSettled(writes);
  return true;
}

export function ImagingSheet({
  open,
  onOpenChange,
  exam,
  documentsEnabled,
  readOnly = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `null` creates an exam; a row edits it. */
  exam: ImagingExam | null;
  /** The `inboundDocuments` module: off leaves the documents block out. */
  documentsEnabled: boolean;
  /**
   * A reader without MANAGE on the labs section: every field shows, nothing
   * can be changed, and the sheet has no footer (it closes like any sheet).
   */
  readOnly?: boolean;
}) {
  const { t } = useTranslations();
  const { create, update, remove } = useImagingMutations();
  const queryClient = useQueryClient();
  // Files uploaded in this sheet, with the day each was filed on.
  const uploads = useRef(new Map<string, string | null>());
  // Set once the sheet has settled (saved, discarded or deleted).
  const settled = useRef(false);
  const settle = (kept: readonly string[], day: string | null) => {
    settled.current = true;
    const pending = new Map(uploads.current);
    uploads.current.clear();
    void settleUploads(pending, kept, day).then((changed) => {
      if (changed) void invalidateKeys(queryClient, documentDependentKeys);
    });
  };
  // An upload is the form's until it settles; one landing after that is
  // settled on arrival, as a file of a form that is gone.
  const keepUpload = (id: string, day: string | null) => {
    uploads.current.set(id, day);
    if (settled.current) settle([], null);
  };
  // Every way the sheet closes without saving: Cancel, a dismissal (after the
  // unsaved-input question when there is input), a link out of the sheet.
  const close = (next: boolean) => {
    if (!next) settle([], null);
    onOpenChange(next);
  };
  const today = useTodayKey();
  const [seed] = useState(() => draftFrom(exam, today));
  const [draft, setDraft] = useState<ImagingDraft>(seed);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [footerEl, setFooterEl] = useState<HTMLDivElement | null>(null);

  const isEdit = exam !== null;
  const body = bodyFrom(draft, seed);
  const busy = create.isPending || update.isPending || remove.isPending;
  const set = <K extends keyof ImagingDraft>(key: K, value: ImagingDraft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));

  const submit = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!body) return;
    setError(null);
    try {
      if (isEdit) {
        await update.mutateAsync({ id: exam.id, body });
        toastWrittenOutcome("success", t("imaging.updated"));
      } else {
        await create.mutateAsync(body);
        toastWrittenOutcome("success", t("imaging.created"));
      }
      settle(draft.documentIds, draft.day);
      onOpenChange(false);
    } catch (err) {
      const message = localizedApiError(err, t, "imaging.saveFailed");
      setError(message);
      showErrorToast(message, { cause: err });
    }
  };

  const footer = (
    <ActionPair>
      {isEdit ? (
        <ActionMenu disabled={busy} slot="imaging-more">
          <DropdownMenuItem onClick={() => setConfirmingDelete(true)}>
            <Trash2 className="mr-2 size-4" />
            {t("common.delete")}
          </DropdownMenuItem>
        </ActionMenu>
      ) : null}
      <Button
        type="button"
        variant="outline"
        onClick={() => close(false)}
        disabled={busy}
      >
        {t("common.cancel")}
      </Button>
      <Button
        type="submit"
        form="imaging-form"
        data-slot="imaging-save"
        disabled={!body || busy || uploading}
      >
        {busy ? (
          <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
        ) : null}
        {t("common.save")}
      </Button>
    </ActionPair>
  );

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={close}
      dirty={JSON.stringify(draft) !== JSON.stringify(seed)}
      title={
        readOnly && isEdit
          ? t(`imaging.modality.${exam.modality}`)
          : t(isEdit ? "imaging.editTitle" : "imaging.createTitle")
      }
      footer={
        readOnly ? undefined : <div ref={setFooterEl} className="flex w-full" />
      }
    >
      <form
        id="imaging-form"
        onSubmit={(event) => void submit(event)}
        className="space-y-4"
        data-slot="imaging-form"
      >
        <fieldset disabled={readOnly} className="contents">
          <ImagingFields draft={draft} set={set} today={today} />
        </fieldset>

        {documentsEnabled && readOnly ? (
          <ImagingDocumentsReadOnly linked={exam?.documents ?? []} />
        ) : documentsEnabled ? (
          <ImagingDocuments
            day={draft.day}
            open={open}
            selected={draft.documentIds}
            onChange={(ids) => set("documentIds", ids)}
            linked={exam?.documents ?? []}
            onUploadingChange={setUploading}
            onUploaded={keepUpload}
          />
        ) : null}

        {error ? (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        ) : null}

        {footerEl ? createPortal(footer, footerEl) : null}
      </form>

      {isEdit && !readOnly ? (
        <AlertDialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("imaging.deleteTitle")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t("imaging.deleteDescription")}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={remove.isPending}>
                {t("common.cancel")}
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                data-slot="imaging-delete-confirm"
                disabled={remove.isPending}
                onClick={() =>
                  remove.mutate(exam.id, {
                    onSuccess: () => {
                      toastWrittenOutcome("success", t("imaging.deleted"));
                      settle([], null);
                      onOpenChange(false);
                    },
                    onError: (failure) =>
                      showErrorToast(t("imaging.deleteFailed"), {
                        cause: failure,
                      }),
                  })
                }
              >
                {t("common.delete")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </ResponsiveSheet>
  );
}
