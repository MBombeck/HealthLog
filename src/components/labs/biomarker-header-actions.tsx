"use client";

import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { toast } from "sonner";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { RowMenu } from "@/components/ui/row-menu";
import { apiDelete } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { invalidateKeys, labDependentKeys } from "@/lib/query-keys";

/**
 * The marker's own controls in the detail page header: one overflow menu
 * that holds Edit and Delete. Delete removes the marker and every reading under
 * it, so it no longer sits as a same-size icon next to Edit, where a slip of
 * the thumb was the most expensive tap on the page; it is one menu away and
 * still asks first. Hide (in the edit sheet) stays the reversible way out.
 *
 * Rendered only for a caller who may manage the labs section; a delegate who
 * may only add results sees neither control.
 */
export function BiomarkerHeaderActions({
  biomarkerId,
  canEdit,
  onEdit,
}: {
  biomarkerId: string;
  /** False until the marker has loaded. */
  canEdit: boolean;
  onEdit: () => void;
}) {
  // One "⋯" beside the page's one button: Edit, then Delete, which still
  // asks first. Edit stood as an icon of its own beside it.
  const { t } = useTranslations();
  const router = useRouter();
  const queryClient = useQueryClient();

  const deleteMarker = useMutation({
    mutationFn: () => apiDelete(`/api/biomarkers/${biomarkerId}`),
    onSuccess: () => {
      toast.success(t("labs.biomarker.deletedToast"));
      void invalidateKeys(queryClient, labDependentKeys);
      router.push("/labs");
    },
    onError: (failure) =>
      showErrorToast(t("labs.biomarker.deleteError"), { cause: failure }),
  });

  return (
    <RowMenu
      label={t("common.moreOptions")}
      slot="biomarker-more-actions"
      remove={{
        label: t("labs.biomarker.delete"),
        title: t("labs.biomarker.deleteConfirmTitle"),
        body: t("labs.biomarker.deleteConfirmDescription"),
        onConfirm: () => deleteMarker.mutate(),
      }}
    >
      <DropdownMenuItem onSelect={onEdit} disabled={!canEdit}>
        <Pencil aria-hidden="true" />
        {t("labs.biomarker.edit")}
      </DropdownMenuItem>
    </RowMenu>
  );
}
