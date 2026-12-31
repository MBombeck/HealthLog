"use client";

/**
 * The settings rows of a merge (#2247). On an Apple Health medication: "same
 * as one I already track", which opens the picker with what it would do. On
 * the medication that took one over: the way back, while it exists.
 *
 * For the owner and a managed profile's guardian, whom the route admits; the
 * caller renders it for nobody else.
 */
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { ConfirmDialog } from "@/components/ui/confirm-button";
import { ListItem } from "@/components/ui/list-row";
import { apiDelete, apiGet } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { recordHref } from "@/lib/links/hrefs";
import type { MergeView } from "@/lib/medications/merge/view";
import { invalidateMedicationReads, queryKeys } from "@/lib/query-keys";

import { MedicationMergeSheet } from "./medication-merge-sheet";

type Merged = MergeView["merged"][number];

/** One read for the rows and for the delete dialog beside them. */
export function useMedicationMerge(medicationId: string) {
  return useQuery({
    queryKey: queryKeys.medicationMerge(medicationId),
    queryFn: () => apiGet<MergeView>(`/api/medications/${medicationId}/merge`),
  });
}

export function MedicationMergeRows({
  medication,
  className,
}: {
  medication: { id: string; name: string };
  className?: string;
}) {
  const { t } = useTranslations();
  const [open, setOpen] = useState(false);
  const [separating, setSeparating] = useState<Merged | null>(null);
  const { data } = useMedicationMerge(medication.id);
  if (!data) return null;

  return (
    <>
      {data.candidates.length > 0 && (
        <ListItem
          className={className}
          data-slot="medication-merge-row"
          title={t("medications.merge.action")}
          onSelect={() => setOpen(true)}
        />
      )}
      {data.merged.map((merged) => (
        <ListItem
          key={merged.medicationId}
          className={className}
          data-slot="medication-separate-row"
          title={t("medications.merge.separate")}
          meta={merged.name}
          onSelect={() => setSeparating(merged)}
        />
      ))}
      {open && (
        <MedicationMergeSheet
          medication={medication}
          view={data}
          onClose={() => setOpen(false)}
        />
      )}
      {separating && (
        <SeparateDialog
          merged={separating}
          keptName={medication.name}
          onClose={() => setSeparating(null)}
        />
      )}
    </>
  );
}

function SeparateDialog({
  merged,
  keptName,
  onClose,
}: {
  merged: Merged;
  keptName: string;
  onClose: () => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  async function separate() {
    setBusy(true);
    try {
      await apiDelete(`/api/medications/${merged.medicationId}/merge`);
      toast.success(t("medications.merge.separatedToast"));
      onClose();
      router.push(recordHref("medication", merged.medicationId));
    } catch (failure) {
      showErrorToast(t("common.saveFailed"), { cause: failure });
      setBusy(false);
    }
    void invalidateMedicationReads(queryClient);
  }

  const body = [
    t("medications.merge.separateBody", {
      name: merged.name,
      count: merged.returning,
    }),
    ...(merged.staying > 0
      ? [
          t("medications.merge.separateStaying", {
            name: keptName,
            count: merged.staying,
          }),
        ]
      : []),
    t("medications.merge.separateUntil", {
      date: fmt.date(new Date(merged.separableUntil)),
    }),
  ].join(" ");

  return (
    <ConfirmDialog
      open
      onOpenChange={(next) => !next && onClose()}
      title={t("medications.merge.separateTitle", { name: merged.name })}
      body={body}
      confirmLabel={t("medications.merge.separateConfirm")}
      onConfirm={() => void separate()}
      pending={busy}
      holdOpen
      slot="medication-separate"
    />
  );
}
