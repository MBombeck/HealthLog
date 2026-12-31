/**
 * What a message says about its writer's safety, in every shipped language.
 *
 * No list knows every way of saying it, so there are two:
 *
 *   - `clear`: the sentence says it plainly. The routes answer with
 *     `crisisReply()` before anything else runs, a model included.
 *   - `distress`: something near it. A model answers, and its `distressFirst`
 *     contract puts the person first. The list is read only when no model can
 *     (`withCrisisReply`): then the helplines stand under the reason.
 *
 * Nothing in the app may promise that every such message is recognised.
 */
import { CLEAR_PHRASES } from "./clear-phrases";
import { DISTRESS_PHRASES } from "./distress-phrases";
import { bankMatches } from "./match";

/** Whether the message says plainly that its writer may hurt themselves. */
export function mentionsCrisis(message: string): boolean {
  return bankMatches(CLEAR_PHRASES, message);
}

/** Whether the message sounds like distress, a plain crisis included. */
export function soundsDistressed(message: string): boolean {
  return mentionsCrisis(message) || bankMatches(DISTRESS_PHRASES, message);
}
