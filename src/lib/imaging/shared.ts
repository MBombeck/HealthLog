/**
 * Imaging exams (#1672): the wire contract shared by the routes, the OpenAPI
 * table and the client.
 *
 * One entry per exam. The modality, the day and the side are structured; the
 * body part, the facility, the requesting doctor and the conclusion are the
 * person's own words and are sealed at rest. The files are vault documents
 * filed against the exam, never a second store.
 *
 * `userId` is never a body field. Nothing is mandatory but the modality and
 * the day: an exam saves with those two and fills in later.
 *
 * The day is a date-only value: `YYYY-MM-DD` (or the instant shipped clients
 * send), judged in the owner's zone, stored at 12:00 UTC. The schemas are
 * therefore built per request from that zone.
 */
import { z } from "zod/v4";

import { dateOnlyInput } from "@/lib/validations/date-only";

/** Mirrors the Prisma enum `ImagingModality`; append-only. */
export const IMAGING_MODALITIES = [
  "MRI",
  "CT",
  "X_RAY",
  "ULTRASOUND",
  "MAMMOGRAPHY",
  "OTHER",
] as const;
export type ImagingModality = (typeof IMAGING_MODALITIES)[number];

/** Mirrors the Prisma enum `ImagingSide`. */
export const IMAGING_SIDES = ["LEFT", "RIGHT", "BOTH"] as const;
export type ImagingSide = (typeof IMAGING_SIDES)[number];

/** Field bounds, shared with the form so it refuses what the server would. */
export const IMAGING_TEXT_MAX = {
  bodyPart: 80,
  facility: 120,
  requestingDoctor: 120,
  conclusion: 2000,
} as const;

/** The link service's own cap. */
export const IMAGING_MAX_DOCUMENTS = 100;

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

/** One filed document. `label` and `date` are null when the grant cannot see the vault. */
export interface ImagingExamDocumentDTO {
  id: string;
  label: string | null;
  date: string | null;
  mimeType: string | null;
  redacted: boolean;
}

export interface ImagingExamDTO {
  id: string;
  modality: ImagingModality;
  /** The exam day, ISO-8601; its first ten characters are the date. */
  performedAt: string;
  side: ImagingSide | null;
  bodyPart: string | null;
  facility: string | null;
  requestingDoctor: string | null;
  conclusion: string | null;
  documents: ImagingExamDocumentDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface ImagingExamListDTO {
  exams: ImagingExamDTO[];
}

/**
 * The examined region as one phrase: the body part with its side, either
 * alone, or null when the exam has neither. The side is never set straight
 * after the part as an adjective: in a language with grammatical gender the
 * adjective would have to agree with whatever noun the person typed
 * ("Coluna lombar esquerdo"). The frame a visit's body site uses
 * (`encounters.bodySiteWithSide`, "Knee (left)") sets it apart instead, and
 * the side labels are phrased to stand on their own ("lado esquerdo", "côté
 * gauche"), so the phrase reads right for every part.
 */
export function imagingRegionLabel(
  t: (key: string, params?: Record<string, string | number>) => string,
  bodyPart: string | null,
  /** An `ImagingSide`; the report data carries it as a plain string. */
  side: ImagingSide | string | null,
): string | null {
  const part = bodyPart?.trim() || null;
  const sideLabel = side ? t(`imaging.side.${side}`) : null;
  if (part && sideLabel) {
    return t("encounters.bodySiteWithSide", { site: part, side: sideLabel });
  }
  return part ?? sideLabel;
}
