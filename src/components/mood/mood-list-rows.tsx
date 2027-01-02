"use client";

/**
 * One mood entry as a desktop table row and as a mobile card, with the note
 * preview and source label both share.
 */
import { Pencil } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TableCell, TableRow } from "@/components/ui/table";
import { DeleteButton } from "@/components/data-list";
import { DayLink } from "@/components/day/day-link";
import { useInstant } from "@/hooks/use-instant";
import { useTranslations } from "@/lib/i18n/context";
import { MOOD_LABEL_KEYS } from "@/lib/mood/labels";
import type { MoodContextWire } from "@/lib/mood/context";
import type { RatedFactor } from "./mood-tag-picker";
import { ClampedText } from "@/components/ui/clamped-text";
import { useEntryTagNames } from "./use-entry-tag-names";

export interface MoodEntry {
  id: string;
  date: string;
  mood: string;
  score: number;
  tags: string[];
  // Structured-tag keys + free-text note.
  tagKeys: string[];
  ratedFactors: RatedFactor[];
  // The five level-A values, absent on entries written before them.
  a1?: number | null;
  a2?: number | null;
  a3?: number | null;
  a4?: number | null;
  a5?: number | null;
  note: string | null;
  // The day context, null on entries that carry none.
  context: MoodContextWire | null;
  /**
   * The IANA zone this entry's `date` is anchored to, or null on a legacy row.
   * Read by the linked-day block so an entry logged in another country is
   * looked up under ITS day rather than under the corrector's.
   */
  tz: string | null;
  source: string;
  moodLoggedAt: string;
}

interface MoodRowProps {
  entry: MoodEntry;
  isSelected: boolean;
  canManage: boolean;
  noteExpanded: boolean;
  onToggleNote: () => void;
  onToggleRow: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

export function MoodTableRow({
  entry,
  isSelected,
  canManage: canManageMind,
  noteExpanded,
  onToggleNote,
  onToggleRow,
  onEdit,
  onDelete,
}: MoodRowProps) {
  const { t } = useTranslations();
  const instant = useInstant();
  const tags = useEntryTagNames(entry);
  return (
    <TableRow
      data-state={isSelected ? "selected" : undefined}
      data-mood-entry-id={entry.id}
    >
      <TableCell className="pl-4">
        {canManageMind && (
          <Checkbox
            checked={isSelected}
            onCheckedChange={onToggleRow}
            aria-label={t("dataList.selectRow")}
          />
        )}
      </TableCell>
      <TableCell className="font-semibold tabular-nums">
        {entry.score}{" "}
        <span className="text-muted-foreground font-normal">
          (
          {MOOD_LABEL_KEYS[entry.mood]
            ? t(MOOD_LABEL_KEYS[entry.mood])
            : entry.mood}
          )
        </span>
      </TableCell>
      <TableCell className="text-muted-foreground max-w-[18rem] text-sm whitespace-normal">
        {/* Clamped like the note below: a long tag line never pushes the
          date and the actions out of the row. */}
        {tags.names ? (
          <ClampedText
            text={tags.names}
            lines={2}
            className="[overflow-wrap:anywhere]"
          />
        ) : (
          tags.none && <span>-</span>
        )}
        {entry.note && (
          <MoodNoteText
            note={entry.note}
            expanded={noteExpanded}
            onToggle={onToggleNote}
          />
        )}
      </TableCell>
      <TableCell className="text-muted-foreground text-sm">
        {/* The entry's own day (its `date`, cut
          in the zone it was logged in) opens the day. */}
        <DayLink date={entry.date.slice(0, 10)}>
          {instant(entry.moodLoggedAt)}
        </DayLink>
      </TableCell>
      <TableCell>
        {entry.source !== "MANUAL" && (
          <Badge variant="outline" className="text-xs">
            {formatMoodSource(entry.source, t)}
          </Badge>
        )}
      </TableCell>
      <TableCell className="pr-4 text-right">
        <div className="flex items-center justify-end gap-1">
          {canManageMind && (
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              onClick={onEdit}
              aria-label={t("common.edit")}
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
          )}
          <DeleteButton
            domain="mind"
            className="desk:size-control-compact"
            onConfirm={onDelete}
            title={t("mood.deleteConfirmTitle")}
            description={t("mood.deleteConfirmDescription")}
          />
        </div>
      </TableCell>
    </TableRow>
  );
}

export function MoodCardRow({
  entry,
  isSelected,
  canManage: canManageMind,
  noteExpanded,
  onToggleNote,
  onToggleRow,
  onEdit,
  onDelete,
}: MoodRowProps) {
  const { t } = useTranslations();
  const instant = useInstant();
  const tags = useEntryTagNames(entry);
  return (
    <div
      data-testid="mood-row"
      data-mood-entry-id={entry.id}
      data-state={isSelected ? "selected" : undefined}
      className="bg-card border-border data-[state=selected]:border-primary/60 data-[state=selected]:bg-primary/5 flex items-center justify-between rounded-lg border p-3"
    >
      <div className="flex items-center gap-2 overflow-hidden">
        {/* The 16px Checkbox is itself a `<button role=checkbox>`, so
          its 44px wrapper is a plain `<div>` (a button may not nest in a
          button, and React fails hydration on it); the Checkbox owns the
          44px hit area through an `after` hit-slop. */}
        {canManageMind && (
          <div className="flex size-11 shrink-0 items-center justify-center">
            <Checkbox
              checked={isSelected}
              onCheckedChange={onToggleRow}
              aria-label={t("dataList.selectRow")}
              className="relative after:absolute after:-inset-3.5"
            />
          </div>
        )}
        <div className="bg-muted flex h-8 w-8 shrink-0 items-center justify-center rounded-lg">
          <span
            data-testid="mood-row-score"
            className="text-lg font-bold tabular-nums"
          >
            {entry.score}
          </span>
        </div>
        <div className="min-w-0">
          <span className="text-sm font-semibold">
            {MOOD_LABEL_KEYS[entry.mood]
              ? t(MOOD_LABEL_KEYS[entry.mood])
              : entry.mood}
          </span>
          <p className="text-muted-foreground truncate text-xs">
            <DayLink date={entry.date.slice(0, 10)}>
              {instant(entry.moodLoggedAt)}
            </DayLink>
          </p>
          {tags.names && (
            <ClampedText
              text={tags.names}
              lines={2}
              className="text-muted-foreground text-xs [overflow-wrap:anywhere]"
            />
          )}
          {entry.note && (
            <MoodNoteText
              note={entry.note}
              expanded={noteExpanded}
              onToggle={onToggleNote}
            />
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {/* Mobile audit: bumped from h-8 w-8 (32px)
          to min-h-11 min-w-11 (44px) so the per-row edit
          and delete actions meet WCAG 2.5.5 on touch
          devices. The desktop table keeps its denser
          h-8 w-8 since pointer targets allow it. */}
        {canManageMind && (
          <Button
            variant="ghost"
            size="icon"
            className="min-h-11 min-w-11"
            onClick={onEdit}
            aria-label={t("common.edit")}
          >
            <Pencil className="h-4 w-4" />
          </Button>
        )}
        <DeleteButton
          domain="mind"
          onConfirm={onDelete}
          iconClassName="h-4 w-4"
          title={t("mood.deleteConfirmTitle")}
          description={t("mood.deleteConfirmDescription")}
        />
      </div>
    </div>
  );
}
/**
 * A mood note: the person's words, cut to two lines with the shared way to
 * the rest (`ClampedText`). The open state lives in the list, which keeps it
 * per entry across the desktop table and the mobile card.
 */
export function MoodNoteText({
  note,
  expanded,
  onToggle,
}: {
  note: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="mt-0.5 min-w-0">
      <ClampedText
        text={note}
        lines={2}
        open={expanded}
        onOpenChange={onToggle}
        slot="mood-note-text"
        toggleSlot="mood-note-toggle"
        // The person's words in foreground; italic sets them off from app copy.
        className="text-foreground text-sm italic"
      >
        {note}
      </ClampedText>
    </div>
  );
}

/**
 * A `MoodEntry.source` value with its localized label. MANUAL shows in the
 * source filter only (a manual row carries no badge in the table).
 */
export function formatMoodSource(
  source: string,
  t: ReturnType<typeof useTranslations>["t"],
): string {
  switch (source) {
    case "MANUAL":
      return t("mood.sourceManual");
    case "MOODLOG":
      return t("mood.sourceMoodlog");
    case "WEB":
      return t("mood.sourceWeb");
    case "TELEGRAM":
      return t("mood.sourceTelegram");
    case "DAYLIO":
      return t("mood.sourceDaylio");
    case "NOTIFICATION":
      return t("mood.sourceNotification");
    case "APPLE_HEALTH":
      return t("mood.sourceAppleHealth");
    default:
      return source;
  }
}
