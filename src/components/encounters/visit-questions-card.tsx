"use client";

/**
 * What the person wants to ask at this visit, as rows to tick off.
 *
 * Every change goes out on its own as it is made, apart from the form's Save
 * below it: at the visit the list is ticked off on a phone while a second
 * device may still add to it. A row ticks wherever it is tapped; editing,
 * moving and removing sit behind its "⋯". Text is stored when its field is
 * left, and the form's Save waits for it (`useQuestionsStored`), so a question
 * typed right before the tap is not lost to an edit that locks the list.
 *
 * Writable while the stored visit is planned. Afterwards the list stays as it
 * was, and a visit without one shows no card. The app never writes a question
 * itself.
 *
 * What is typed belongs to the card, not to its field: another device can end
 * the visit, fill the list or delete the question under an open field, and the
 * field goes with the next read. The words then stay as a row of their own
 * that says why, until they are copied or discarded.
 */
import {
  useId,
  useState,
  type Dispatch,
  type FocusEvent,
  type SetStateAction,
} from "react";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { ActionMenu } from "@/components/ui/action-menu";
import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import { Textarea } from "@/components/ui/textarea";
import {
  useEncounterDetail,
  useQuestionWrite,
  type QuestionWrite,
} from "@/hooks/use-encounter-questions";
import { localizedApiError } from "@/lib/api/localized-error";
import type { Encounter } from "@/hooks/use-encounters";
import type { EncounterQuestionDTO } from "@/lib/encounters/questions";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";
import {
  ENCOUNTER_QUESTION_TEXT_MAX,
  ENCOUNTER_QUESTIONS_MAX,
} from "@/lib/encounters/question-limits";

export function VisitQuestionsCard({ encounter }: { encounter: Encounter }) {
  const { t } = useTranslations();
  // The row the sheet was opened from carries the list too, so the card
  // stands from the first frame and the detail read only brings it up to date.
  const visit = useEncounterDetail(encounter.id).data ?? encounter;
  const write = useQuestionWrite(encounter.id);
  const [added, setAdded] = useState("");
  // One draft per question: a refused edit keeps its field while another
  // question is edited.
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const titleId = useId();

  const { questions } = visit;
  // Absent means not loaded, never "no questions".
  if (!questions) return null;
  const writable = visit.status === "PLANNED";
  const full = questions.length >= ENCOUNTER_QUESTIONS_MAX;
  const draft = (id: string, text: string) =>
    setDrafts((open) => ({ ...open, [id]: text }));
  /** Close a question's field; with `sent`, only while it still holds that. */
  const drop = (id: string, sent?: string) =>
    setDrafts((open) => {
      if (sent !== undefined && open[id]?.trim() !== sent) return open;
      const { [id]: _closed, ...rest } = open;
      return rest;
    });

  // Typed words that no field can take any more, and why.
  const stranded: Array<{
    id: string;
    text: string;
    why: string;
    clear: () => void;
  }> = [];
  for (const [id, text] of Object.entries(drafts)) {
    const stored = questions.find((question) => question.id === id);
    if ((writable && stored) || text === stored?.text) continue;
    stranded.push({
      id,
      text,
      why: stored
        ? "apiErrors.encounter.questions-locked"
        : "apiErrors.encounter.question-not-found",
      clear: () => drop(id),
    });
  }
  if (added.trim() && (!writable || full)) {
    stranded.push({
      id: "add",
      text: added,
      why: writable
        ? "apiErrors.encounter.questions-limit"
        : "apiErrors.encounter.questions-locked",
      clear: () => setAdded(""),
    });
  }
  if (!writable && questions.length === 0 && stranded.length === 0) return null;

  /** Send one change; true once it is stored, false after saying why not. */
  const send = async (change: QuestionWrite): Promise<boolean> => {
    try {
      await write.mutateAsync(change);
      return true;
    } catch (error) {
      showErrorToast(
        localizedApiError(error, t, "encounters.questions.saveFailed"),
        { cause: error },
      );
      return false;
    }
  };

  return (
    // Named like the fields of the form it stands above.
    <div className="space-y-2" data-slot="visit-questions">
      <p id={titleId} className="text-sm font-medium">
        {t("encounters.questions.title")}
      </p>
      <ListGroup aria-labelledby={titleId}>
        {questions.map((question, index) =>
          writable && drafts[question.id] !== undefined ? (
            <EditRow
              key={question.id}
              question={question}
              text={drafts[question.id]}
              onText={(text) => draft(question.id, text)}
              onCancel={() => drop(question.id)}
              onSave={async (text) => {
                const saved = await send({
                  kind: "change",
                  id: question.id,
                  text,
                });
                if (saved) drop(question.id, text);
              }}
            />
          ) : (
            <QuestionRow
              key={question.id}
              question={question}
              writable={writable}
              first={index === 0}
              last={index === questions.length - 1}
              onDone={(done) =>
                void send({ kind: "change", id: question.id, done })
              }
              // After the menu let go of the focus, or it would take it
              // back from the field that opens and close it again.
              onEdit={() => setTimeout(() => draft(question.id, question.text))}
              onMove={(by) =>
                void send({
                  kind: "change",
                  id: question.id,
                  index: index + by,
                })
              }
              onRemove={() => void send({ kind: "remove", id: question.id })}
            />
          ),
        )}
        {writable && !full ? (
          <AddRow
            key="add"
            text={added}
            onText={setAdded}
            onAdd={(text) => send({ kind: "add", text })}
          />
        ) : null}
        {stranded.map(({ id, ...row }) => (
          <StrandedRow key={`stranded-${id}`} {...row} />
        ))}
      </ListGroup>
    </div>
  );
}

function QuestionRow({
  question,
  writable,
  first,
  last,
  onDone,
  onEdit,
  onMove,
  onRemove,
}: {
  question: EncounterQuestionDTO;
  writable: boolean;
  first: boolean;
  last: boolean;
  onDone: (done: boolean) => void;
  onEdit: () => void;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslations();
  const id = `visit-question-${question.id}`;
  return (
    <ListItem
      data-question-id={question.id}
      leading={
        <Checkbox
          id={id}
          checked={question.done}
          disabled={!writable}
          onCheckedChange={(checked) => onDone(checked === true)}
        />
      }
      title={
        // The whole question, never cut: it is read out at the visit. The
        // label stretches over the row, so the row ticks wherever it is hit.
        <Label
          htmlFor={id}
          className={cn(
            "block leading-snug break-words whitespace-pre-wrap",
            writable &&
              "cursor-pointer after:absolute after:inset-0 after:content-['']",
            question.done && "text-muted-foreground line-through",
          )}
        >
          {question.text}
        </Label>
      }
      trailing={
        writable ? (
          <div className="relative z-10">
            <ActionMenu quiet slot="visit-question-menu">
              <DropdownMenuItem onSelect={onEdit}>
                <Pencil className="size-4" aria-hidden />
                {t("common.edit")}
              </DropdownMenuItem>
              {first ? null : (
                <DropdownMenuItem onSelect={() => onMove(-1)}>
                  <ArrowUp className="size-4" aria-hidden />
                  {t("dashboard.moveUp")}
                </DropdownMenuItem>
              )}
              {last ? null : (
                <DropdownMenuItem onSelect={() => onMove(1)}>
                  <ArrowDown className="size-4" aria-hidden />
                  {t("dashboard.moveDown")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem variant="destructive" onSelect={onRemove}>
                <Trash2 className="size-4" aria-hidden />
                {t("common.delete")}
              </DropdownMenuItem>
            </ActionMenu>
          </div>
        ) : undefined
      }
    />
  );
}

/**
 * Whether a blur means the field was left. Switching to another window blurs
 * it too, and it is still the active element then.
 */
const left = (event: FocusEvent<HTMLElement>) =>
  document.activeElement !== event.currentTarget;

/** Words that could not be stored: kept until copied or discarded. */
function StrandedRow({
  text,
  why,
  clear,
}: {
  text: string;
  why: string;
  clear: () => void;
}) {
  const { t } = useTranslations();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch (error) {
      // No clipboard here (plain http, a denied permission): the words stay.
      showErrorToast(t("common.error"), { cause: error });
      return;
    }
    toast.success(t("common.copied"));
    clear();
  };
  return (
    <li
      className="space-y-2 px-4 py-3"
      data-slot="visit-question-stranded"
      data-unsaved
    >
      <p className="text-sm break-words whitespace-pre-wrap">{text}</p>
      <p role="status" className="text-muted-foreground text-xs">
        {`${t("encounters.questions.saveFailed")} ${t(why)}`}
      </p>
      <ActionPair variant="compact">
        <Button type="button" variant="outline" size="sm" onClick={clear}>
          {t("dashboard.quickEntryDiscard.confirm")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void copy()}
        >
          {t("common.copy")}
        </Button>
      </ActionPair>
    </li>
  );
}

function EditRow({
  question,
  text,
  onText,
  onCancel,
  onSave,
}: {
  question: EncounterQuestionDTO;
  text: string;
  onText: (text: string) => void;
  onCancel: () => void;
  onSave: (text: string) => Promise<void>;
}) {
  const { t } = useTranslations();
  const commit = () => {
    const next = text.trim();
    if (next.length === 0 || next === question.text) onCancel();
    else void onSave(next);
  };
  return (
    <li data-unsaved={text === question.text ? undefined : true}>
      <form
        className="flex px-4 py-2"
        onSubmit={(event) => {
          event.preventDefault();
          commit();
        }}
      >
        <Textarea
          autoFocus
          className="bg-transparent"
          rows={2}
          value={text}
          maxLength={ENCOUNTER_QUESTION_TEXT_MAX}
          aria-label={t("encounters.questions.title")}
          enterKeyHint="done"
          onChange={(event) => onText(event.target.value)}
          onBlur={(event) => {
            if (left(event)) commit();
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey) return;
            if (event.nativeEvent.isComposing) return;
            event.preventDefault();
            event.currentTarget.blur();
          }}
        />
      </form>
    </li>
  );
}

function AddRow({
  text,
  onText,
  onAdd,
}: {
  text: string;
  onText: Dispatch<SetStateAction<string>>;
  onAdd: (text: string) => Promise<boolean>;
}) {
  const { t } = useTranslations();
  const label = t("encounters.questions.add");
  const commit = async () => {
    if (text.trim().length === 0) return;
    // Emptied at once, so a second tap adds nothing twice and the next
    // question can be typed; a refused one comes back into the field, before
    // whatever was typed there since.
    onText("");
    if (!(await onAdd(text)))
      onText((next) => (next ? `${text} ${next}` : text));
  };
  return (
    <li data-unsaved={text.trim() ? true : undefined}>
      <form
        className="flex min-h-14 items-center gap-2 px-4 py-2"
        onSubmit={(event) => {
          event.preventDefault();
          void commit();
        }}
      >
        <Input
          value={text}
          maxLength={ENCOUNTER_QUESTION_TEXT_MAX}
          placeholder={label}
          aria-label={label}
          enterKeyHint="done"
          data-testid="visit-question-text"
          onChange={(event) => onText(event.target.value)}
          onBlur={(event) => {
            if (left(event)) void commit();
          }}
        />
        <Button
          type="submit"
          variant="outline"
          size="icon"
          aria-label={label}
          disabled={text.trim().length === 0}
        >
          <Plus className="size-4" aria-hidden />
        </Button>
      </form>
    </li>
  );
}
