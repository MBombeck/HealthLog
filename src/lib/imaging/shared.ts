/**
 * Imaging exams (#1672): the wire contract shared by the routes, the OpenAPI
 * table and the client. The request schemas live in `./schemas.ts`, so the
 * client imports this file without pulling zod into the browser bundle.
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
