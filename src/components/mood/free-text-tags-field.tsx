"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTranslations } from "@/lib/i18n/context";

/**
 * The free-text tags of an entry ("Tags, comma-separated"), the old way of
 * tagging. Shown only for an entry that has some, so they stay visible and
 * editable; every other entry takes tags from the structured picker. The
 * GLP-1 side-effect chips of the new-entry sheet still write free-text tags,
 * so an entry saved with one shows this field when it is edited.
 */
export function FreeTextTagsField({
  entryTags,
  value,
  onChange,
}: {
  /** The tags the entry was opened with; the field shows when there are any. */
  entryTags: readonly string[];
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslations();
  if (entryTags.length === 0) return null;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="edit-tags" optional>
          {t("mood.tags")}
        </Label>
        <span className="text-muted-foreground text-xs">
          {t("mood.tagsHelp")}
        </span>
      </div>
      <Input
        id="edit-tags"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t("mood.tagsPlaceholder")}
      />
    </div>
  );
}
