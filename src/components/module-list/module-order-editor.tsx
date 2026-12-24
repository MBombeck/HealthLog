"use client";

import { useState } from "react";

import { ArrangeActions } from "@/components/settings/_arrange-actions";
import { ArrangeList } from "@/components/ui/arrange-list";
import { EmptyState } from "@/components/ui/empty-state";
import { moveId, sameOrder } from "@/lib/insights-layout-reorder";
import { useTranslations } from "@/lib/i18n/context";

/**
 * The reorder list shared by settings pages (Vorsorge, Illness, Labs, Labs
 * categories, Medications categories).
 *
 * A flat `ArrangeList` (grip, name, arrows) whose moves gather in a draft,
 * with `ArrangeActions` under it: Cancel drops the draft, Save hands the
 * full id order to `onSave`. Every host therefore saves the same way, the
 * start page's. A draft moved back to the saved order is no draft.
 */

export interface ReorderItem {
  id: string;
  /** Primary label. */
  name: string;
  /** Optional secondary line (muted). */
  secondary?: string;
}

interface ModuleOrderEditorProps {
  /** The list in its saved order. */
  items: ReorderItem[];
  /**
   * Write the full id order. A `false` answer (a failed write) keeps the
   * draft, so the person can try again.
   */
  onSave: (order: string[]) => Promise<boolean>;
}

/**
 * Resolves the draft after a save attempt: if successful, clears only the
 * exact submitted snapshot. Moves made while the write was pending are
 * preserved in the current draft.
 */
export function clearSubmittedDraft(
  current: string[] | null,
  submitted: string[],
): string[] | null {
  return current === submitted ? null : current;
}

export function ModuleOrderEditor({ items, onSave }: ModuleOrderEditorProps) {
  const { t } = useTranslations();
  const [draft, setDraft] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);

  if (items.length === 0) {
    return <EmptyState variant="plain" title={t("moduleList.reorder.empty")} />;
  }

  // The draft's order over the saved rows; a row the draft does not know yet
  // (added meanwhile) keeps its saved place after the drafted ones.
  const byId = new Map(items.map((item) => [item.id, item]));
  const shown = draft
    ? [
        ...draft.flatMap((id) => byId.get(id) ?? []),
        ...items.filter((item) => !draft.includes(item.id)),
      ]
    : items;
  const shownIds = shown.map((item) => item.id);
  const savedIds = items.map((item) => item.id);

  async function handleSave() {
    if (saving || !draft) return;
    const submitted = draft;
    setSaving(true);
    let ok = false;
    try {
      ok = await onSave(submitted);
    } finally {
      setSaving(false);
    }
    if (ok) setDraft((current) => clearSubmittedDraft(current, submitted));
  }

  return (
    <div className="space-y-4">
      <ArrangeList
        data-slot="module-order-editor"
        rowSlot="module-reorder-row"
        handleSlot="module-drag-handle"
        disabled={saving}
        onReorder={(fromId, toId) =>
          setDraft(() => {
            const next = moveId(shownIds, fromId, toId);
            return sameOrder(next, savedIds) ? null : next;
          })
        }
        items={shown.map((item) => ({
          id: item.id,
          label: item.name,
          caption: item.secondary,
        }))}
      />
      <ArrangeActions
        dirty={draft !== null}
        saving={saving}
        saveSlot="module-order-save"
        onSave={() => void handleSave()}
        onCancel={() => setDraft(null)}
      />
    </div>
  );
}
