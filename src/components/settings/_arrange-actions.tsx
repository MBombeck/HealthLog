"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { Loader2, RotateCcw } from "lucide-react";

import {
  SeededFormDiscardDialog,
  useSeededFormDismissal,
} from "@/components/forms/use-seeded-form-dismissal";
import { SettingsCardActions } from "@/components/settings/_card-actions";
import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { useTranslations } from "@/lib/i18n/context";

/**
 * `<ArrangeActions>` — the action row of an editor built on `ArrangeList`.
 *
 * One mechanic for every one of them, the start page's: Reset stands first
 * as an outline button; Cancel and Save appear once there is a draft, Cancel
 * dropping it, Save writing it. An editor the person opened on purpose (the
 * Insights overview's inline editor) passes `open`, so Cancel is there to
 * close it before anything changed.
 *
 * A reset with `confirm` writes the defaults at once after the question and
 * the person's arrangement is gone, so the question's answer is the
 * destructive one; a reset without puts the defaults into the draft, which
 * Save then writes or Cancel drops.
 *
 * Leaving the page with a draft asks first (`UnsavedArrangement`), as the
 * account profile does: the lists used to save at every move, so a person
 * who moves a row and goes on expects it to stay.
 */
export interface ArrangeReset {
  slot: string;
  label: string;
  onReset: () => void;
  pending?: boolean;
  disabled?: boolean;
  confirm?: { title: string; body: string; confirmLabel: string };
}

export function ArrangeActions({
  dirty,
  saving,
  onSave,
  onCancel,
  reset,
  open = false,
  saveDisabled = false,
  saveSlot,
}: {
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onCancel: () => void;
  reset?: ArrangeReset;
  /** Cancel and Save stand while the editor is open, even without a draft. */
  open?: boolean;
  /** A reason beyond `saving` to hold Save back. */
  saveDisabled?: boolean;
  saveSlot?: string;
}) {
  const { t } = useTranslations();
  const icon = <RotateCcw className="h-3.5 w-3.5" />;
  // Nothing to offer yet: no empty row under the list.
  if (!reset && !dirty && !open) return null;
  return (
    <SettingsCardActions data-arrange-actions="">
      {dirty ? <UnsavedArrangement saving={saving} /> : null}
      {reset?.confirm ? (
        <ConfirmButton
          slot={reset.slot}
          variant="outline"
          size="sm"
          icon={icon}
          label={reset.label}
          title={reset.confirm.title}
          body={reset.confirm.body}
          confirmLabel={reset.confirm.confirmLabel}
          disabled={saving || reset.disabled}
          pending={reset.pending}
          onConfirm={reset.onReset}
          destructive
        />
      ) : reset ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-slot={reset.slot}
          disabled={saving || reset.disabled}
          onClick={reset.onReset}
        >
          {icon}
          {reset.label}
        </Button>
      ) : null}
      {dirty || open ? (
        // Cancel and Save wrap as one: on a phone the row breaks after Reset,
        // never between the pair, so Save does not stand alone.
        <ActionPair>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-slot={saveSlot ? `${saveSlot}-cancel` : undefined}
            onClick={onCancel}
            disabled={saving}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            data-slot={saveSlot}
            onClick={onSave}
            disabled={saving || !dirty || saveDisabled}
          >
            {saving && (
              <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
            )}
            {t("common.save")}
          </Button>
        </ActionPair>
      ) : null}
    </SettingsCardActions>
  );
}

/** Asks before a link, the back button or a closed tab drops the draft. */
function UnsavedArrangement({ saving }: { saving: boolean }) {
  const router = useRouter();
  const navigate = useCallback(
    (target: string) => router.push(target),
    [router],
  );
  const leaving = useSeededFormDismissal({
    seed: false,
    // Mounted only while there is a draft.
    value: true,
    blocked: saving,
    guardNavigation: true,
    navigate,
  });
  return (
    <SeededFormDiscardDialog
      open={leaving.discardDialogOpen}
      onConfirm={leaving.confirmDiscard}
      onCancel={leaving.cancelDiscard}
    />
  );
}
