/** Request schemas of the imaging exams (`./shared.ts`). */
import { z } from "zod/v4";

import { dateOnlyInput } from "@/lib/validations/date-only";

import {
  IMAGING_MODALITIES,
  IMAGING_SIDES,
  IMAGING_TEXT_MAX,
  IMAGING_MAX_DOCUMENTS,
} from "./shared";

/** Free text: trimmed, an empty string clears the field. */
function text(max: number) {
  return z
    .string()
    .max(max)
    .transform((value) => value.trim())
    .nullable()
    .optional();
}

const documentIds = z
  .array(z.string().min(1).max(40))
  .max(IMAGING_MAX_DOCUMENTS)
  .optional();

const fields = {
  bodyPart: text(IMAGING_TEXT_MAX.bodyPart),
  side: z.enum(IMAGING_SIDES).nullable().optional(),
  facility: text(IMAGING_TEXT_MAX.facility),
  requestingDoctor: text(IMAGING_TEXT_MAX.requestingDoctor),
  conclusion: text(IMAGING_TEXT_MAX.conclusion),
  /** Present: replaces the filed documents (empty array clears). Absent: left alone. */
  documentIds,
};

export function imagingExamCreateSchema(timeZone: string) {
  return z.object({
    modality: z.enum(IMAGING_MODALITIES),
    performedAt: dateOnlyInput(timeZone),
    ...fields,
  });
}

export function imagingExamUpdateSchema(timeZone: string) {
  return z.object({
    modality: z.enum(IMAGING_MODALITIES).optional(),
    performedAt: dateOnlyInput(timeZone).optional(),
    ...fields,
  });
}
