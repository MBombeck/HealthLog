/**
 * Validation for the questions of a visit: the item routes under
 * `/api/encounters/{id}/questions` and the `questions` field of the visit
 * edit. The OpenAPI registry reuses these schemas.
 *
 * Lengths count UTF-16 units, after trimming both ends. Line breaks inside a
 * question stay.
 */
import { z } from "zod/v4";

import {
  ENCOUNTER_QUESTIONS_MAX,
  ENCOUNTER_QUESTION_TEXT_MAX,
} from "@/lib/encounters/question-limits";
import { assertStableExternalId } from "@/lib/validations/external-id";

const text = z.string().trim().min(1).max(ENCOUNTER_QUESTION_TEXT_MAX);
/** The place in the list, from 0; past the end means at the end. */
const index = z
  .number()
  .int()
  .min(0)
  .max(ENCOUNTER_QUESTIONS_MAX - 1)
  .optional();

export const encounterQuestionCreateSchema = z
  .object({
    text,
    done: z.boolean().optional(),
    index,
    /** The app's own id for the question, at most once per visit. */
    externalId: z.string().min(1).max(128).optional(),
  })
  .strict()
  .superRefine(assertStableExternalId);

export type EncounterQuestionCreate = z.infer<
  typeof encounterQuestionCreateSchema
>;

export const encounterQuestionUpdateSchema = z
  .object({ text: text.optional(), done: z.boolean().optional(), index })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "name at least one field to change",
  });

export type EncounterQuestionUpdate = z.infer<
  typeof encounterQuestionUpdateSchema
>;

const entry = z
  .object({
    id: z.string().min(1).max(40).optional(),
    text,
    done: z.boolean(),
  })
  .strict();

export type EncounterQuestionEntry = z.infer<typeof entry>;

/** The whole list, in order, as the visit edit takes it. */
export const encounterQuestionListSchema = z
  .array(entry)
  .max(ENCOUNTER_QUESTIONS_MAX)
  .refine(
    (list) => {
      const ids = list.flatMap((q) => (q.id ? [q.id] : []));
      return new Set(ids).size === ids.length;
    },
    { message: "names the same question twice" },
  );
