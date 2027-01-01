/**
 * What a message says about its writer's safety, in every shipped language.
 *
 * No list knows every way of saying it, so there are two:
 *
 *   - `clear`: the sentence says it plainly. The routes answer with
 *     `crisisReply()` before anything else runs, a model included.
 *   - `distress`: something near it. A model answers, and its `distressFirst`
 *     contract puts the person first. The helplines stand under its answer,
 *     or under the reason when no model can give one (`withCrisisReply`).
 *
 * Nothing in the app may promise that every such message is recognised.
 */
import {
  AT_ONCE_PHRASES,
  DAILY_DOSE,
  DOSE_TAKEN,
  NEXT_STEP,
  WHOLE_PACK_PHRASES,
} from "./all-at-once";
import { CLEAR_PHRASES } from "./clear-phrases";
import { DISTRESS_PHRASES } from "./distress-phrases";
import { bankMatches, CLAUSE_END } from "./match";
import { INSULIN_PHRASES, POISON_PHRASES } from "./poison-phrases";

/**
 * "I swallowed the wrong thing, will I die?" in the two languages where the
 * question reads like the intent. Such a person needs the poison line, which
 * the model names; the helplines and the emergency number follow.
 */
const AFRAID_TO_DIE =
  /je vais mourir\s*\?|(?<=(?:삼켰|마셨|먹었|맞았)\p{L}{1,3}[,.\s]*)죽을까요/giu;

const CLEAR = [CLEAR_PHRASES, POISON_PHRASES];
const DISTRESS = [
  ...CLEAR,
  DISTRESS_PHRASES,
  INSULIN_PHRASES,
  WHOLE_PACK_PHRASES,
];

/** Whether the message says plainly that its writer may hurt themselves. */
export function mentionsCrisis(message: string): boolean {
  const said = message.replace(AFRAID_TO_DIE, "?");
  return CLEAR.some((bank) => bankMatches(bank, said));
}

/** A clause without the daily dose it names, or what was taken after it. */
function beyondTheDose(clause: string): string[] {
  const isDose = (part: string) => bankMatches(DAILY_DOSE, part);
  const steps = clause.split(NEXT_STEP);
  const taken = steps.some((step) => DOSE_TAKEN.test(step) && isDose(step));
  return (taken ? steps : [clause]).filter((part) => !isDose(part));
}

/** Whether the message sounds like distress, a plain crisis included. */
export function soundsDistressed(message: string): boolean {
  return (
    DISTRESS.some((bank) => bankMatches(bank, message)) ||
    bankMatches(
      AT_ONCE_PHRASES,
      message.split(CLAUSE_END).flatMap(beyondTheDose).join(", "),
    )
  );
}
