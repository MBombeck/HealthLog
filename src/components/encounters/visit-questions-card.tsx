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
 */
import { useId, useState, type FocusEvent } from "react";
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from "lucide-react";

import { ActionMenu } from "@/components/ui/action-menu";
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
  const [editing, setEditing] = useState<string | null>(null);
  const titleId = useId();

  const { questions } = visit;
  // Absent means not loaded, never "no questions".
  if (!questions) return null;
  const writable = visit.status === "PLANNED";
  if (!writable && questions.length === 0) return null;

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
          editing === question.id ? (
            <EditRow
              key={question.id}
              question={question}
              onCancel={() => setEditing(null)}
              onSave={async (text) => {
                const saved = await send({
                  kind: "change",
                  id: question.id,
                  text,
                });
                if (saved) setEditing(null);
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
              onEdit={() => setTimeout(() => setEditing(question.id))}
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
        {writable && questions.length < ENCOUNTER_QUESTIONS_MAX ? (
          <AddRow key="add" onAdd={(text) => send({ kind: "add", text })} />
        ) : null}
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

function EditRow({
  question,
  onCancel,
  onSave,
}: {
  question: EncounterQuestionDTO;
  onCancel: () => void;
  onSave: (text: string) => Promise<void>;
}) {
  const { t } = useTranslations();
  const [text, setText] = useState(question.text);
  const commit = () => {
    const next = text.trim();
    if (next.length === 0 || next === question.text) onCancel();
    else void onSave(next);
  };
  return (
    <li>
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
          onChange={(event) => setText(event.target.value)}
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

function AddRow({ onAdd }: { onAdd: (text: string) => Promise<boolean> }) {
  const { t } = useTranslations();
  const [text, setText] = useState("");
  const label = t("encounters.questions.add");
  const commit = async () => {
    if (text.trim().length === 0) return;
    // Emptied at once, so a second tap adds nothing twice and the next
    // question can be typed; a refused one comes back into the field.
    setText("");
    if (!(await onAdd(text))) setText((next) => next || text);
  };
  return (
    <li>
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
          onChange={(event) => setText(event.target.value)}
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
