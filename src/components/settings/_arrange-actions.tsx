"use client";

import { Loader2, RotateCcw } from "lucide-react";

import { SettingsCardActions } from "@/components/settings/_card-actions";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { useTranslations } from "@/lib/i18n/context";

/**
 * `<ArrangeActions>` — the action row of an editor built on `ArrangeList`.
 *
 * One mechanic for every one of them, the start page's: Reset stands first,
 * outline and neutral (it puts back a default the person can change again,
 * so it is never red); Cancel and Save appear once there is a draft, Cancel
 * dropping it, Save writing it. An editor the person opened on purpose (the
 * Insights overview's inline editor) passes `open`, so Cancel is there to
 * close it before anything changed.
 *
 * A reset with `confirm` writes the defaults at once after the question; one
 * without puts the defaults into the draft, which Save then writes.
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
  return (
    <SettingsCardActions data-arrange-actions="">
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
        <>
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
        </>
      ) : null}
    </SettingsCardActions>
  );
}
