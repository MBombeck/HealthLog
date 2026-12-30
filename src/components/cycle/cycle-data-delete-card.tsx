"use client";

import { useState } from "react";
import { Loader2, Trash2 } from "lucide-react";

import { SettingsCardActions } from "@/components/settings/_card-actions";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { SettingsCard } from "@/components/settings/settings-card";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-button";
import { useRecordSurfacePart } from "@/hooks/use-record-surface";
import { useTranslations } from "@/lib/i18n/context";
import { PAGES } from "@/lib/links/pages";

import { useDeleteCycleData, useHasCycleData } from "./use-cycle-data-delete";

/**
 * "Delete all cycle data", shaped like the bulk deletions on Settings →
 * Advanced. It stands at the end of the cycle page's settings tab, and on
 * Advanced while cycle tracking is off, because the cycle page is closed then
 * and the data is still stored. Nothing stored, or a record the server would
 * refuse the deletion on: no card.
 */
export function CycleDataDeleteCard() {
  const { t } = useTranslations();
  const mayDelete = useRecordSurfacePart(PAGES.cycle, "deleteData");
  const hasData = useHasCycleData(mayDelete);
  const remove = useDeleteCycleData();
  const [open, setOpen] = useState(false);

  if (!mayDelete || !hasData) return null;
  return (
    <SettingsCard data-slot="cycle-data-delete-card">
      <SettingsCardHeader icon={Trash2} title={t("cycle.deleteAll.title")} />
      <SettingsCardActions>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={remove.isPending}
          onClick={() => setOpen(true)}
          aria-label={t("cycle.deleteAll.title")}
          data-slot="cycle-data-delete-trigger"
        >
          {remove.isPending ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
          ) : (
            <Trash2 className="h-3.5 w-3.5" />
          )}
          {t("common.delete")}
        </Button>
        <ConfirmDialog
          open={open}
          onOpenChange={(next) => {
            if (!remove.isPending) setOpen(next);
          }}
          title={t("cycle.deleteAll.confirmTitle")}
          body={t("cycle.deleteAll.confirmBody")}
          confirmLabel={t("settings.finalDelete")}
          onConfirm={() =>
            remove.mutate(undefined, { onSettled: () => setOpen(false) })
          }
          pending={remove.isPending}
          slot="cycle-data-delete"
          holdOpen
          destructive
        />
      </SettingsCardActions>
    </SettingsCard>
  );
}
