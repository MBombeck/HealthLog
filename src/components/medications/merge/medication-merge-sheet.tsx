"use client";

/**
 * "Same as one I already track" (#2247): pick the medication, read what
 * stays, moves and is kept once, confirm. The counts come from the server and
 * go back with the confirmation, so nothing else is ever written than what
 * stood here.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { FieldGroup } from "@/components/ui/field-group";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ApiError, apiGet, apiPost } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { recordHref } from "@/lib/links/hrefs";
import { formatDose } from "@/lib/medications/format-dose";
import type { MergeView } from "@/lib/medications/merge/view";
import { invalidateMedicationReads, queryKeys } from "@/lib/query-keys";

type Translate = ReturnType<typeof useTranslations>["t"];

/** What the person can do about a refusal; null for a plain failure. */
function refusalText(error: unknown, t: Translate): string | null {
  const code = error instanceof ApiError ? error.meta?.errorCode : undefined;
  switch (code) {
    case "medications.merge.changed":
      return t("medications.merge.changed");
    case "medications.merge.importRunning":
      return t("medications.merge.importRunning");
    case "medications.merge.rescue":
      return t("medications.merge.rescue");
    default:
      return null;
  }
}

export function MedicationMergeSheet({
  medication,
  view,
  onClose,
}: {
  medication: { id: string; name: string };
  view: MergeView;
  onClose: () => void;
}) {
  const { t, locale } = useTranslations();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [into, setInto] = useState(view.suggestedId ?? "");
  const [busy, setBusy] = useState(false);
  const kept = view.candidates.find((c) => c.id === into);
  const previewKey = queryKeys.medicationMergePreview(medication.id, into);

  const { data, error } = useQuery({
    queryKey: previewKey,
    queryFn: () =>
      apiGet<MergeView>(
        `/api/medications/${medication.id}/merge?into=${encodeURIComponent(into)}`,
      ),
    enabled: into !== "",
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const preview = data?.preview;

  /** Name and dose; the app sends "—" for a dose Apple Health lacks. */
  const described = (name: string, dose: string) =>
    [name, /[\p{L}\p{N}]/u.test(dose) && formatDose(dose, t, locale)]
      .filter(Boolean)
      .join(", ");

  async function merge() {
    if (!preview) return;
    setBusy(true);
    try {
      await apiPost(`/api/medications/${medication.id}/merge`, {
        into,
        expected: { moved: preview.moved, joined: preview.joined },
      });
      toast.success(t("medications.merge.mergedToast"));
      onClose();
      // This page's medication is hidden now; its reads would answer 404.
      queryClient.removeQueries({
        queryKey: queryKeys.medicationDetail(medication.id),
      });
      router.replace(recordHref("medication", into));
      void invalidateMedicationReads(queryClient);
    } catch (failure) {
      showErrorToast(refusalText(failure, t) ?? t("common.saveFailed"), {
        cause: failure,
      });
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: previewKey });
    }
  }

  return (
    <ResponsiveSheet
      open
      onOpenChange={(open) => !open && !busy && onClose()}
      title={t("medications.merge.action")}
      footer={
        <Button
          disabled={busy || !preview}
          aria-busy={busy || undefined}
          onClick={() => void merge()}
          data-slot="medication-merge-confirm"
        >
          {t("medications.merge.confirm")}
        </Button>
      }
    >
      <div className="space-y-4" data-slot="medication-merge-sheet">
        <div className="space-y-2 text-sm">
          <p className="font-medium">{t("medications.sourceAppleHealth")}</p>
          <p data-slot="medication-merge-from">
            {described(medication.name, view.dose)}
          </p>
        </div>
        <FieldGroup
          label={t("medications.detail.settingsTab.rows.medication")}
          htmlFor="medication-merge-into"
        >
          <Select value={into} onValueChange={setInto} disabled={busy}>
            <SelectTrigger
              id="medication-merge-into"
              className="min-h-11 w-full sm:min-h-9"
            >
              <SelectValue placeholder={t("medications.merge.placeholder")} />
            </SelectTrigger>
            <SelectContent>
              {view.candidates.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {described(c.name, c.dose)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FieldGroup>

        {error && (
          <p role="alert" className="text-destructive text-sm">
            {refusalText(error, t) ?? t("common.loadFailed")}
          </p>
        )}
        {/* Read out once picked: what "Merge" would do. */}
        <div role="status" className="space-y-4">
          {kept?.differs && (
            <p
              className="text-warning text-sm"
              data-slot="medication-merge-differs"
            >
              {t("medications.merge.differs")}
            </p>
          )}
          {preview && kept && (
            <ul
              className="list-disc space-y-1 ps-5 text-sm"
              data-slot="medication-merge-preview"
            >
              <li>{t("medications.merge.keeps", { name: kept.name })}</li>
              <li>{t("medications.merge.moved", { count: preview.moved })}</li>
              {preview.joined > 0 && (
                <li>
                  {t("medications.merge.joined", { count: preview.joined })}
                </li>
              )}
              {preview.setsAside && (
                <li>
                  {t("medications.merge.setsAside", { name: medication.name })}
                </li>
              )}
              <li>
                {t("medications.merge.undo", { days: preview.separableDays })}
              </li>
            </ul>
          )}
        </div>
      </div>
    </ResponsiveSheet>
  );
}
