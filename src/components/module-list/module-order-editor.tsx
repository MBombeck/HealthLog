"use client";

import { ArrangeList } from "@/components/ui/arrange-list";
import { EmptyState } from "@/components/ui/empty-state";
import { reorderById } from "@/lib/insights-layout-reorder";
import { useTranslations } from "@/lib/i18n/context";

/**
 * v1.18.6 — generic, controlled reorder list shared by settings pages
 * (Vorsorge / Illness / Labs / Medications categories).
 *
 * A flat `ArrangeList` (grip, name, arrows) fully controlled through `items`
 * and `onChange`. Hosts either persist moves immediately (the module list
 * prefs) or buffer them into a draft with `ArrangeActions` (the medication
 * category order). The swap-and-renumber logic is the shared `reorderById`
 * helper.
 */

export interface ReorderItem {
  id: string;
  /** Primary label. */
  name: string;
  /** Optional secondary line (muted). */
  secondary?: string;
}

interface ModuleOrderEditorProps {
  /** The list in its current effective order. */
  items: ReorderItem[];
  /** Persist the full id order after every move. */
  onChange: (order: string[]) => void;
}

export function ModuleOrderEditor({ items, onChange }: ModuleOrderEditorProps) {
  const { t } = useTranslations();

  if (items.length === 0) {
    return <EmptyState variant="plain" title={t("moduleList.reorder.empty")} />;
  }

  return (
    <ArrangeList
      data-slot="module-order-editor"
      rowSlot="module-reorder-row"
      handleSlot="module-drag-handle"
      onReorder={(fromId, toId) =>
        onChange(
          reorderById(
            items.map((item, order) => ({ id: item.id, order })),
            fromId,
            toId,
          ).map((r) => r.id),
        )
      }
      items={items.map((item) => ({
        id: item.id,
        label: item.name,
        caption: item.secondary,
      }))}
    />
  );
}
