"use client";

import { useId, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";

import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useRovingRadioGroup } from "@/hooks/use-roving-radio-group";
import { useIdempotentPost } from "@/lib/api/use-idempotent-post";
import { localizedApiError } from "@/lib/api/localized-error";
import { useTranslations } from "@/lib/i18n/context";
import type {
  SideEffectTaxonomy,
  SideEffectTaxonomyEntry,
} from "@/lib/medications/side-effects/resolve-taxonomy";
import { queryKeys } from "@/lib/query-keys";

interface SideEffectLogSheetProps {
  medicationId: string;
  /** What this medication offers, as the server resolved it. */
  taxonomy: SideEffectTaxonomy;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Logs one side effect: the entry, how strong it felt, a note. Entries,
 * groups, severity steps and the note rule are the server's `taxonomy`; the
 * sheet holds no list of its own. A list whose every group has a name (GLP-1)
 * is picked group first; any other shows its entries at once.
 *
 * Mount it while open, so each opening starts blank.
 */
export function SideEffectLogSheet({
  medicationId,
  taxonomy,
  open,
  onOpenChange,
}: SideEffectLogSheetProps) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const formId = useId();

  const byGroup = taxonomy.groups.every((group) => group.label !== null);
  const [groupKey, setGroupKey] = useState(taxonomy.groups[0]!.key);
  const [entry, setEntry] = useState<SideEffectTaxonomyEntry | null>(null);
  const [severity, setSeverity] = useState<number | null>(null);
  const [notes, setNotes] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  // The action row sits in the sheet's pinned footer; the submit button
  // keeps its form through the `form` attribute.
  const [footerEl, setFooterEl] = useState<HTMLDivElement | null>(null);

  const groups = byGroup
    ? taxonomy.groups.filter((group) => group.key === groupKey)
    : taxonomy.groups;

  const post = useIdempotentPost();
  const create = useMutation({
    mutationFn: (payload: {
      entry: string;
      severity: number;
      notes: string | null;
    }) => post(`/api/medications/${medicationId}/side-effects`, payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.medicationSideEffects(medicationId),
      });
      onOpenChange(false);
    },
    onError: (failure) =>
      setFormError(
        localizedApiError(failure, t, "medications.sideEffects.saveError"),
      ),
  });

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const note = notes.trim();
    if (!entry) {
      setFormError(t("medications.sideEffects.errorEntry"));
    } else if (!severity) {
      setFormError(t("medications.sideEffects.errorSeverity"));
    } else if (entry.noteRequired && !note) {
      setFormError(t("apiErrors.medication.sideEffect.noteRequired"));
    } else {
      create.mutate({ entry: entry.entry, severity, notes: note || null });
    }
  }

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("medications.sideEffects.sheetTitle")}
      footer={<div ref={setFooterEl} className="flex w-full" />}
    >
      <form
        id={formId}
        onSubmit={handleSubmit}
        className="space-y-4"
        aria-label={t("medications.sideEffects.sheetTitle")}
      >
        {byGroup && (
          <div className="space-y-1.5">
            <Label htmlFor="side-effect-category">
              {t("medications.sideEffects.categoryLabel")}
            </Label>
            <Select
              value={groupKey}
              onValueChange={(next) => {
                setGroupKey(next);
                // The picked entry belongs to the group just left.
                setEntry(null);
              }}
            >
              <SelectTrigger
                id="side-effect-category"
                className="w-full"
                data-slot="side-effect-category-trigger"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {taxonomy.groups.map((group) => (
                  <SelectItem key={group.key} value={group.key}>
                    {group.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}

        <div className="space-y-1.5">
          <Label>{t("medications.sideEffects.entryLabel")}</Label>
          <EntryPicker
            groups={groups}
            showGroupNames={!byGroup}
            value={entry}
            onChange={setEntry}
          />
        </div>

        <div className="space-y-1.5">
          <Label>{t("medications.sideEffects.severityLabel")}</Label>
          <SeverityPicker
            steps={taxonomy.severity}
            value={severity}
            onChange={setSeverity}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="side-effect-notes">
            {entry?.noteRequired
              ? t("medications.sideEffects.notesLabelRequired")
              : t("medications.sideEffects.notesLabel")}
          </Label>
          <Textarea
            id="side-effect-notes"
            value={notes}
            onChange={(event) =>
              setNotes(event.target.value.slice(0, taxonomy.noteMaxLength))
            }
            placeholder={t("medications.sideEffects.notesPlaceholder")}
            rows={3}
            maxLength={taxonomy.noteMaxLength}
            aria-required={entry?.noteRequired || undefined}
            enterKeyHint="done"
            // Compact notes-row padding override; primitive's
            // px-3 py-2 is too tall inside the side-effect modal.
            className="px-2 py-1.5"
          />
          <p className="text-muted-foreground text-right text-xs">
            {notes.length} / {taxonomy.noteMaxLength}
          </p>
        </div>

        {formError && (
          <p className="text-destructive text-sm" role="alert">
            {formError}
          </p>
        )}
      </form>
      {footerEl
        ? createPortal(
            <ActionPair>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                {t("common.cancel")}
              </Button>
              <Button type="submit" form={formId} disabled={create.isPending}>
                {create.isPending && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
                )}
                {t("medications.sideEffects.submitCta")}
              </Button>
            </ActionPair>,
            footerEl,
          )
        : null}
    </ResponsiveSheet>
  );
}

/** The entries as chips, one radio group across every group shown. */
function EntryPicker({
  groups,
  showGroupNames,
  value,
  onChange,
}: {
  groups: SideEffectTaxonomy["groups"];
  showGroupNames: boolean;
  value: SideEffectTaxonomyEntry | null;
  onChange: (entry: SideEffectTaxonomyEntry) => void;
}) {
  const { t } = useTranslations();
  const entries = groups.flatMap((group) => group.entries);
  const { getRadioProps } = useRovingRadioGroup({
    count: entries.length,
    selectedIndex: value ? entries.indexOf(value) : -1,
    onSelect: (index) => onChange(entries[index]!),
  });
  return (
    <div
      className="space-y-3"
      role="radiogroup"
      aria-label={t("medications.sideEffects.entryLabel")}
    >
      {groups.map((group) => (
        <div key={group.key} className="space-y-1.5">
          {showGroupNames && group.label && (
            <p className="text-muted-foreground text-xs">{group.label}</p>
          )}
          <div className="flex flex-wrap gap-1.5">
            {group.entries.map((candidate) => (
              <button
                type="button"
                key={candidate.entry}
                role="radio"
                aria-checked={candidate === value}
                onClick={() => onChange(candidate)}
                {...getRadioProps(entries.indexOf(candidate))}
                className={`flex min-h-11 items-center justify-center rounded-full border px-2.5 py-1 text-xs transition-colors sm:min-h-9 ${
                  candidate === value
                    ? "border-primary bg-primary text-primary-foreground"
                    : "border-border bg-background text-foreground hover:bg-muted"
                }`}
              >
                {candidate.label}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** How strong it felt, in the server's steps. */
function SeverityPicker({
  steps,
  value,
  onChange,
}: {
  steps: SideEffectTaxonomy["severity"];
  value: number | null;
  onChange: (severity: number) => void;
}) {
  const { t } = useTranslations();
  const { getRadioProps } = useRovingRadioGroup({
    count: steps.length,
    selectedIndex: steps.findIndex((step) => step.value === value),
    onSelect: (index) => onChange(steps[index]!.value),
  });
  return (
    <div
      className="flex flex-wrap gap-1.5"
      role="radiogroup"
      aria-label={t("medications.sideEffects.severityLabel")}
    >
      {steps.map((step, index) => (
        <button
          type="button"
          key={step.value}
          role="radio"
          aria-checked={step.value === value}
          onClick={() => onChange(step.value)}
          {...getRadioProps(index)}
          className={`min-w-[2.5rem] rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
            step.value === value
              ? "border-primary bg-primary text-primary-foreground"
              : "border-border bg-background text-foreground hover:bg-muted"
          }`}
        >
          <span aria-hidden className="block text-sm">
            {step.value}
          </span>
          <span className="block text-xs opacity-80">{step.label}</span>
        </button>
      ))}
    </div>
  );
}
