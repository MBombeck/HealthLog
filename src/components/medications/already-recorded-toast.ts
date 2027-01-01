import { toast } from "sonner";

import {
  alreadyRecordedAt,
  type RecordedTimeFormat,
} from "@/lib/medications/already-recorded";
import { doseTranslator } from "@/lib/medications/dose-state/terms";

type Translator = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/** Two sentences to read, the second one to act on. */
const HINT_TOAST_MS = 10_000;

/**
 * The control that opens the intake form, by the name it has where the take
 * was tapped: the page's "Log intake", or "Log past dose" on the detail page.
 */
export type IntakeControl =
  "medications.intakeForm.title" | "medications.detail.verlauf.backfill";

/** What the intake route answers about a dose that was already there. */
export interface AlreadyTakenAnswer {
  takenAt?: string | null;
  /** The slot of the plan the recorded take is on; null for one on no slot. */
  slotInstant?: string | null;
}

/** One write that found its dose recorded. */
export interface AlreadyTakenDose {
  name: string;
  answer: AlreadyTakenAnswer;
  /** Where `t` does not already speak of this one medication. */
  deliveryForm?: string | null;
}

/**
 * The notice of a take or skip that recorded nothing, on every surface. How to
 * record a real second dose is said only for a take, and only on a plan: an
 * as-needed medication has no extra dose, its next take is simply recorded.
 */
export function showAlreadyRecorded(
  input: {
    doses: readonly AlreadyTakenDose[];
    skipped: boolean;
    t: Translator;
    /** `intake-control-on-surface.test.ts` holds it to the surface. */
    control?: IntakeControl;
  } & RecordedTimeFormat,
): void {
  const { doses, skipped, t, formatTime, formatDay } = input;
  const control = input.control ?? "medications.intakeForm.title";
  // About several doses at once the question would not say which one it means.
  const [only] = doses.length === 1 ? doses : [];
  const hint = !skipped && only?.answer.takenAt && only.answer.slotInstant;
  const lines = doses.map(({ name, answer, deliveryForm }) => {
    const { takenAt } = answer;
    return (
      alreadyRecordedAt({
        t,
        name,
        deliveryForm,
        takenAt,
        formatTime,
        formatDay,
      }) ??
      doseTranslator(t, deliveryForm)("medications.intakeAlreadyTaken", {
        name,
      })
    );
  });
  if (lines.length === 0) return;
  toast.info(
    lines.join("; "),
    hint
      ? {
          // The form, not the card: there the next tap can be a planned dose.
          description: t("medications.alreadyRecorded.extraHint", {
            form: t(control),
          }),
          duration: HINT_TOAST_MS,
        }
      : undefined,
  );
}
