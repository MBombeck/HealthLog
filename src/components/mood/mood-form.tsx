"use client";

import { localDateTimeValue } from "@/components/day/prefill";
import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { ActionMenu } from "@/components/ui/action-menu";
import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { DateTimeField } from "@/components/ui/date-time-field";
import { FieldGroup } from "@/components/ui/field-group";
import { ListChecks, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { showEntrySavedToast } from "@/components/forms/entry-saved-toast";
import {
  useActiveRecordName,
  useRecordCapabilities,
} from "@/hooks/use-record-capabilities";
import { removeSavedMoodEntry } from "@/components/forms/entry-undo";
import { useTranslations } from "@/lib/i18n/context";
import { useRovingRadioGroup } from "@/hooks/use-roving-radio-group";
import {
  invalidateKeys,
  moodDependentKeys,
  refetchInactiveDailyReads,
} from "@/lib/query-keys";
import { localizedApiError } from "@/lib/api/localized-error";
import { useIdempotentPost } from "@/lib/api/use-idempotent-post";
import { SheetSection, SheetSectionCount } from "@/components/ui/sheet-section";
import { MoodTagPicker } from "./mood-tag-picker";
import {
  EMPTY_LEVEL_A,
  levelACreatePayload,
  seedA1FromMood,
  type LevelAState,
} from "./mood-level-a-fields";
import {
  EMPTY_MOOD_CONTEXT,
  contextIsEmpty,
  moodContextPayload,
  type MoodContextState,
} from "./mood-context-fields";
import { MoodDetailsSection } from "./mood-details-section";
import {
  MoodEntrySections,
  moodEntryHoldings,
  useShownEntryParts,
} from "./mood-entry-sections";
import { dayOfLocalInput, useLinkedDayContext } from "./use-linked-day-context";
import { MoodQuickTags } from "./mood-quick-tags";
import { useRecentTags } from "./recent-tags";
import {
  droppedAnyLinkKeys,
  type DroppedLinkKeysWire,
} from "@/lib/mood/dropped-link-keys";
import { moodFaceIcon } from "./mood-tag-icons";
import { nowFieldValue } from "@/lib/tz/instant-field";

// v1.12.0 — best-on-the-left face order for the "How are you?" hero,
// mirroring the iOS `Mood1…Mood5` imageset order. The numeric `score`
// is the server's 1..5 scale; the face icon resolves through
// `moodFaceIcon`.
const MOOD_LEVELS = [
  { value: "SUPER_GUT", score: 5, labelKey: "mood.levelSuperGut" },
  { value: "GUT", score: 4, labelKey: "mood.levelGut" },
  { value: "OKAY", score: 3, labelKey: "mood.levelOkay" },
  { value: "SCHLECHT", score: 2, labelKey: "mood.levelSchlecht" },
  { value: "LAUSIG", score: 1, labelKey: "mood.levelLausig" },
] as const;

interface MoodFormProps {
  onSuccess?: () => void;
  onCancel?: () => void;
  /**
   * v1.4.27 — when the form is mounted inside a
   * `<ResponsiveSheet>` the caller can pass the sheet's footer slot
   * element here. The action-row (kebab + Cancel + Save) is portalled
   * into that slot so the bottom-sheet branch can sticky-pin it; the
   * Save button stays inside the logical `<form>` via the HTML `form`
   * attribute so submit-on-Enter still works.
   */
  footerSlot?: HTMLElement | null;
  /**
   * v1.42 — a calendar day (`YYYY-MM-DD`) to start the date on, when the
   * form is opened from that day. Defaults to now.
   */
  defaultDate?: string;
}

export function MoodForm({
  onSuccess,
  onCancel,
  footerSlot,
  defaultDate,
}: MoodFormProps) {
  const { t } = useTranslations();
  const recordName = useActiveRecordName();
  const { canManageDomain } = useRecordCapabilities();
  const queryClient = useQueryClient();
  const post = useIdempotentPost();

  const [mood, setMood] = useState("");
  const { getRadioProps: getMoodRadioProps } = useRovingRadioGroup({
    count: MOOD_LEVELS.length,
    selectedIndex: MOOD_LEVELS.findIndex((l) => l.value === mood),
    onSelect: (index) => pickMood(MOOD_LEVELS[index]!.value),
  });
  // v1.37 — the five level-A values. Pleasantness follows the picked face
  // until the user moves it themselves; the other four start and stay empty
  // unless somebody answers them.
  const [levelA, setLevelA] = useState<LevelAState>(EMPTY_LEVEL_A);
  const [a1Touched, setA1Touched] = useState(false);
  const [levelAOpen, setLevelAOpen] = useState(false);
  // v1.38 — the day's context. Four closed sections; nothing here is required
  // and an entry that never opens one stores no context row at all.
  const [context, setContext] = useState<MoodContextState>(EMPTY_MOOD_CONTEXT);
  const [tagsInput, setTagsInput] = useState("");
  // v1.8.5 — structured-tag keys picked from the taxonomy catalog.
  const [tagKeys, setTagKeys] = useState<string[]>([]);
  // The free-text note.
  const [note, setNote] = useState("");
  const [moodLoggedAt, setMoodLoggedAt] = useState(() =>
    localDateTimeValue(defaultDate),
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // v1.11.5 — confirm before Reset wipes typed input. Only the content
  // fields the user actively fills count toward "dirty"; the timestamp
  // always carries an auto-populated default, so it is excluded.
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  // v1.17.0 — MRU tag history powers the always-open Quick row; tapping the
  // Quick row's "+" expands the full "More tags" section (controlled so the
  // chip can open it).
  const { recent, recordUse } = useRecentTags();
  const [moreTagsOpen, setMoreTagsOpen] = useState(false);
  const isDirty =
    mood !== "" ||
    tagsInput.trim() !== "" ||
    tagKeys.length > 0 ||
    // A level-A value the user set counts as typed input: Reset must ask
    // before it discards an answer that took five slider moves.
    Object.values(levelA).some((v) => v !== null) ||
    // A filled context section is typed input too: Reset asks before it
    // discards a day somebody described.
    !contextIsEmpty(context) ||
    note.trim() !== "";

  // v1.37 — picking a face suggests a pleasantness value; the suggestion
  // stands until the user moves that slider, after which the two are
  // independent. Moving the slider never changes which face is lit.
  function pickMood(value: string) {
    setMood(value);
    setLevelA((prev) => seedA1FromMood(prev, value, a1Touched));
  }

  function toggleTagKey(key: string) {
    setTagKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  }

  // v1.4.27 — error banner descriptor for the timestamp input.
  const errorId = useId();
  const errorDescriptor = error ? errorId : undefined;

  // v1.4.27 — stable form id so the portalled Save button can
  // associate with this `<form>` element via the HTML `form` attribute
  // even when DOM-mounted inside the `<ResponsiveSheet>` footer slot.
  const formId = useId();

  function resetForm() {
    setMood("");
    setLevelA(EMPTY_LEVEL_A);
    setA1Touched(false);
    setLevelAOpen(false);
    setContext(EMPTY_MOOD_CONTEXT);
    setTagsInput("");
    setTagKeys([]);
    setNote("");
    setMoodLoggedAt(localDateTimeValue(defaultDate));
    setError(null);
  }

  // v1.11.5 — Reset confirms first when the form holds typed input, so a
  // mis-tap can't silently discard a half-written entry. A pristine form
  // resets immediately (nothing to lose).
  function requestReset() {
    if (isDirty) {
      setResetConfirmOpen(true);
    } else {
      resetForm();
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!mood) return;
    setError(null);
    setLoading(true);

    try {
      const timestamp = new Date(moodLoggedAt).toISOString();
      const tags = tagsInput
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);

      const trimmedNote = note.trim();

      const saved = await post<DroppedLinkKeysWire & { id: string }>(
        "/api/mood-entries",
        {
          mood,
          tags: tags.length > 0 ? tags : undefined,
          tagKeys: tagKeys.length > 0 ? tagKeys : undefined,
          note: trimmedNote.length > 0 ? trimmedNote : undefined,
          // v1.37 — only the values somebody answered. An untouched slider
          // sends nothing, and the server writes NULL rather than a middle.
          ...levelACreatePayload(levelA),
          // v1.38 — omitted when nothing was answered, so the create stores no
          // context row rather than a row of NULLs.
          ...(contextIsEmpty(context)
            ? {}
            : { context: moodContextPayload(context) }),
          moodLoggedAt: timestamp,
        },
      );

      // v1.17.0 — promote the saved structured tags to the Quick row's MRU
      // history so the next entry surfaces them as one-tap chips.
      if (tagKeys.length > 0) recordUse(tagKeys);
      const levelLabel = MOOD_LEVELS.find((l) => l.value === mood)?.labelKey;
      resetForm();
      setMoreTagsOpen(false);
      showEntrySavedToast({
        t,
        label: t("nav.capture.mood"),
        value: levelLabel ? t(levelLabel) : undefined,
        recordName,
        undo: canManageDomain("mind")
          ? async () => {
              await removeSavedMoodEntry(saved.id);
              void invalidateKeys(queryClient, moodDependentKeys);
              void refetchInactiveDailyReads(queryClient);
            }
          : undefined,
        edit: { kind: "mood", ids: [saved.id] },
      });
      // The entry landed, but a tag picked here may have been archived or
      // deleted elsewhere since the picker loaded; the server says so.
      if (droppedAnyLinkKeys(saved)) toast.warning(t("mood.tagsNotSaved"));
      onSuccess?.();
      void invalidateKeys(queryClient, moodDependentKeys);
      void refetchInactiveDailyReads(queryClient);
    } catch (err) {
      setError(localizedApiError(err, t, "mood.saveError"));
    } finally {
      setLoading(false);
    }
  }

  const footerNode = (
    <MoodFormFooter
      loading={loading}
      canSave={!!mood}
      formId={formId}
      onReset={requestReset}
      onCancel={onCancel}
    />
  );

  // v1.12.0 — the annotate panel (tags / factors / note / time) reveals
  // only after a mood face is picked, so the icon-first hero is the
  // primary input and a fast log is a single tap + Save.
  const moodPicked = mood !== "";

  // v1.38 — what the other modules already hold for the day being logged.
  // Keyed on the timestamp field, so moving the entry to yesterday shows
  // yesterday's night. Only fetched once a face is picked: an unopened sheet
  // must not cost four modules a query.
  // No third argument, and deliberately: this entry does not exist yet, so it
  // has no stored zone. It will be anchored to the browser's, which is the
  // zone the hook falls back to — the figures shown here are the figures the
  // saved row will sit beside.
  // Nor for a section the person switched off.
  const shown = useShownEntryParts(
    moodEntryHoldings({
      mood,
      levelA,
      context,
      details: tagsInput.trim() !== "" || note.trim() !== "",
    }),
  );
  const linked = useLinkedDayContext(
    dayOfLocalInput(moodLoggedAt),
    moodPicked && shown.sections.includes("linkedDay"),
  );

  return (
    <form id={formId} onSubmit={handleSubmit} className="space-y-4">
      {/* v1.12.0 — "How are you?" 5-face hero. The five faces are a
          radiogroup (best-on-the-left order); tapping one picks the mood
          and reveals the annotate panel below. */}
      <div className="space-y-2" data-slot="mood-face-hero">
        {/* v1.12 — the sheet title ("Add") is the single primary heading;
            the hero question names the face row (a radiogroup, which a
            `<label>` cannot name) rather than a second heading-weight line,
            so the sheet header isn't a doubled heading. */}
        <p id="mood-level-label" className="text-muted-foreground text-sm">
          {t("mood.heroQuestion")}
        </p>
        <div
          role="radiogroup"
          aria-labelledby="mood-level-label"
          className="grid grid-cols-5 gap-1.5 sm:gap-2"
        >
          {MOOD_LEVELS.map((level, index) => {
            const isSelected = mood === level.value;
            const FaceIcon = moodFaceIcon(level.value);
            return (
              <button
                key={level.value}
                type="button"
                role="radio"
                aria-checked={isSelected}
                aria-label={t(level.labelKey)}
                data-slot="mood-face"
                data-mood={level.value}
                onClick={() => pickMood(level.value)}
                {...getMoodRadioProps(index)}
                // The first value control takes the focus when the sheet
                // opens, so a face is one key or tap away.
                autoFocus={index === 0}
                // v1.12 — selected-state unified with the tag tiles and
                // factor steps: `border-primary bg-primary/15 text-primary`
                // on a single 1px border (no `border-2` jump) so the
                // selectable controls read as one design language.
                className={`flex flex-col items-center gap-1.5 rounded-xl border p-2 text-center transition-colors sm:p-3 ${
                  isSelected
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-border text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                <FaceIcon
                  className="h-7 w-7 sm:h-8 sm:w-8"
                  aria-hidden="true"
                />
                <span className="text-2xs leading-tight sm:text-xs">
                  {t(level.labelKey)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {moodPicked && (
        <div className="space-y-3" data-slot="mood-annotate-panel">
          {/* v1.17.0 — always-open Quick row: MRU one-tap tags + a "+" that
              expands the full "More tags" section. The common case stays a
              face + a couple of taps + Save. */}
          <MoodQuickTags
            selected={tagKeys}
            onToggle={toggleTagKey}
            recent={recent}
            onExpand={() => setMoreTagsOpen(true)}
          />

          <FieldGroup htmlFor="mood-logged-at" label={t("mood.timestamp")}>
            <DateTimeField
              id="mood-logged-at"
              value={moodLoggedAt}
              onChange={setMoodLoggedAt}
              // v1.17 — match the server bound: no future instant.
              max={nowFieldValue()}
              required
              aria-required="true"
              aria-invalid={!!error || undefined}
              aria-describedby={errorDescriptor}
            />
          </FieldGroup>

          {/* v1.17.0 — "More tags": the full structured-tag taxonomy
              (binary tiles + custom). Controlled so the Quick row's "+" can
              open it; the badge reports how many tags are selected. */}
          <SheetSection
            title={t("mood.sectionMoreTags")}
            icon={<ListChecks />}
            open={moreTagsOpen}
            onOpenChange={setMoreTagsOpen}
            summary={<SheetSectionCount count={tagKeys.length} />}
          >
            <MoodTagPicker
              selected={tagKeys}
              onToggle={toggleTagKey}
              mode="binary"
            />
          </SheetSection>

          {/* The sections below the tags, all closed: a face alone is a
              complete entry. Which ones show, and in what order, is the
              person's choice (`/settings/mood`). */}
          <MoodEntrySections
            shown={shown}
            levelA={{
              value: levelA,
              onChange: setLevelA,
              onA1Touched: () => setA1Touched(true),
              open: levelAOpen,
              onOpenChange: setLevelAOpen,
            }}
            context={context}
            onContextChange={setContext}
            linked={linked}
            details={
              <MoodDetailsSection
                tagsInput={tagsInput}
                onTagsInputChange={setTagsInput}
                note={note}
                onNoteChange={setNote}
              />
            }
          />
        </div>
      )}

      {error && (
        <div
          id={errorId}
          role="alert"
          aria-live="assertive"
          className="bg-destructive/10 text-destructive rounded-lg p-3 text-sm"
        >
          {error}
        </div>
      )}

      {footerSlot ? createPortal(footerNode, footerSlot) : footerNode}

      {/* v1.11.5 — Reset confirmation. Only opened by `requestReset` when
          the form is dirty; a pristine form skips it entirely. */}
      <AlertDialog open={resetConfirmOpen} onOpenChange={setResetConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("mood.formResetConfirmTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("mood.formResetConfirmBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={resetForm}>
              {t("mood.formResetConfirmAction")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

/** The action row: the reset menu, Cancel and Save, portalled by the form. */
function MoodFormFooter({
  loading,
  canSave,
  formId,
  onReset,
  onCancel,
}: {
  loading: boolean;
  canSave: boolean;
  formId: string;
  onReset: () => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslations();
  return (
    <ActionPair>
      <ActionMenu disabled={loading}>
        <DropdownMenuItem onClick={onReset}>
          <RotateCcw className="mr-2 h-4 w-4" />
          {t("mood.formReset")}
        </DropdownMenuItem>
      </ActionMenu>
      {onCancel && (
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={loading}
        >
          {t("common.cancel")}
        </Button>
      )}
      <Button type="submit" form={formId} disabled={loading || !canSave}>
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
        ) : null}
        {t("common.save")}
      </Button>
    </ActionPair>
  );
}
