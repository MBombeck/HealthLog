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
import { CLEAR_PHRASES } from "./clear-phrases";
import { DISTRESS_PHRASES } from "./distress-phrases";
import { bankMatches } from "./match";
import { INSULIN_PHRASES, POISON_PHRASES } from "./poison-phrases";

/** Whether the message says plainly that its writer may hurt themselves. */
export function mentionsCrisis(message: string): boolean {
  return [CLEAR_PHRASES, POISON_PHRASES].some((bank) =>
    bankMatches(bank, message),
  );
}

/** Whether the message sounds like distress, a plain crisis included. */
export function soundsDistressed(message: string): boolean {
  return (
    mentionsCrisis(message) ||
    [DISTRESS_PHRASES, INSULIN_PHRASES].some((bank) =>
      bankMatches(bank, message),
    )
  );
}
