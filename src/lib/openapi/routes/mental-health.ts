/**
 * OpenAPI route table for the opt-in mental-health screeners
 * (`/api/mental-health/assessments`) and their text
 * (`/api/mental-health/wording`). PHQ-9 / GAD-7 / WHO-5 / SCI.
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`. The request body
 * reuses the runtime Zod schema from `@/lib/validations/mental-health` so the
 * wire contract stays single-source. The list / create responses deliberately
 * exclude the raw item answers — only the server-authoritative total / band /
 * safety flag are exposed there; the per-administration detail read is the one
 * surface that returns the decrypted answers. The iOS client mirrors these
 * DTOs and MUST surface its own crisis-resource card on a positive item-9
 * flag (never rely on server text alone).
 */
import type { ZodOpenApiObject } from "zod-openapi";
import { z } from "zod/v4";

import {
  createAssessmentSchema,
  listAssessmentsSchema,
  questionnaireWordingQuerySchema,
} from "@/lib/validations/mental-health";
import { locales } from "@/lib/i18n/config";
import { ASSESSMENT_WORDINGS } from "@/lib/mental-health/wording/types";

import {
  dataEnvelope,
  idempotencyKeyParameter,
  idempotentWrite,
  recordRefusal,
  stdResponses,
  listEnvelope,
  notFoundResponse,
} from "./shared";

// Zod 4's `.meta()` returns a NEW instance carrying the id rather than
// annotating in place, so each annotated schema is bound to a const and the
// route table below references that const — a bare call would register nothing.
const createMentalHealthAssessmentRequest = createAssessmentSchema.meta({
  id: "CreateMentalHealthAssessmentRequest",
  description:
    "Record one completed screener administration: PHQ-9 (9 items, 0–3), GAD-7 (7 items, 0–3), WHO-5 (5 items, 0–5) or SCI (8 items, 0–4). The array length and per-item ceiling must match the instrument. The item answers are encrypted at rest and never returned. The server computes the total (WHO-5 reports raw-sum × 4 as 0–100) + severity band + item-9 safety flag. `locale` is the reader's app language, with the region when the client knows it (`de-AT`, `zh-Hans-CN`): the region picks the crisis numbers. Set `englishOriginal` when the reader answered in the English original instead of their language's text, and the server records the resulting `wording`. Opt-in, beside mood tracking — this is a screening surface, not a diagnosis.",
});

const listMentalHealthAssessmentsQuery = listAssessmentsSchema.meta({
  id: "ListMentalHealthAssessmentsQuery",
  description:
    "Filter the caller's screener history by instrument; paginate with limit/offset.",
});

const assessmentRow = z
  .object({
    id: z.string(),
    instrument: z.enum(["PHQ9", "GAD7", "WHO5", "SCI"]),
    locale: z.string(),
    wording: z
      .enum(ASSESSMENT_WORDINGS)
      .nullable()
      .describe(
        "Which text the answers were given in. `validated`: the published validated version for `locale` (the original for English). `unvalidated_translation`: a translation written for HealthLog where no validated version exists; clients show that the result is orientation only. `original_en`: the English original, chosen by a reader of another language (`englishOriginal` on create) or shown because that language has no text yet (`zh-CN`; recorded as `validated` before v1.51). Null on administrations recorded before v1.46.",
      ),
    version: z.string(),
    totalScore: z.number(),
    severityBand: z.string(),
    item9Flagged: z.boolean(),
    crisisShownAt: z.string().nullable(),
    takenAt: z.string(),
    createdAt: z.string(),
  })
  .meta({
    id: "MentalHealthAssessment",
    description:
      "One completed screener administration. `severityBand` is a descriptive label for the screen (never a diagnosis). `item9Flagged` is true when the PHQ-9 self-harm item was answered > 0 — the client MUST show crisis resources when it is. Raw per-item answers are intentionally absent from list rows; the by-id detail read returns them decrypted.",
  });

const assessmentDetail = assessmentRow
  .extend({
    items: z.array(z.number().int()).nullable(),
    functionalDifficulty: z.number().int().nullable(),
    itemsUnavailable: z.boolean(),
    source: z
      .string()
      .describe(
        "Where the administration came from: `WEB` or `IOS` (the in-app questionnaire) or `APPLE_HEALTH` (a PHQ-9 / GAD-7 scored assessment from the measurement batch). An `APPLE_HEALTH` row sent without its answers has `items: null` and `itemsUnavailable: true` because the answers were never shared, not because they failed to decrypt. Decode unknown values leniently.",
      ),
  })
  .meta({
    id: "MentalHealthAssessmentDetail",
    description:
      "One administration with its decrypted per-item answers, in the order the instrument presents its items (PHQ-9/GAD-7 answers 0–3, SCI 0–4, WHO-5 0–5). `functionalDifficulty` is the PHQ-9's unscored functional follow-up when it was answered. When the stored blob cannot be decrypted the read degrades honestly: `items` is null, `itemsUnavailable` is true, and the denormalised score fields still answer.",
  });

const crisisResource = z
  .object({
    id: z.string(),
    contacts: z.array(z.string()),
  })
  .meta({ id: "CrisisResource" });

const crisisSet = z
  .object({
    emergencyNumber: z.string(),
    resources: z.array(crisisResource),
  })
  .meta({
    id: "CrisisResourceSet",
    description:
      "Locale-aware crisis-resource signposting, present only when item-9 is flagged. Names resolve via i18n on the client; contacts are literal.",
  });

const createResponse = z
  .object({
    assessment: assessmentRow,
    actionThreshold: z.number(),
    crisis: crisisSet.nullable(),
  })
  .meta({ id: "CreateMentalHealthAssessmentResponse" });

const scorePoint = z.object({
  score: z.number(),
  takenAt: z.string(),
});
const changeVerdict = z
  .enum(["improved", "worsened", "within_threshold"])
  .nullable();

const assessmentTrend = z
  .object({
    instrument: z.enum(["PHQ9", "GAD7", "WHO5"]),
    n: z.number().int(),
    threshold: z
      .number()
      .describe(
        "Meaningful-change threshold in reported points: PHQ-9 5, GAD-7 4, WHO-5 10 (0–100 scale).",
      ),
    higherIsBetter: z.boolean(),
    first: scorePoint,
    previous: scorePoint.nullable(),
    latest: scorePoint,
    changeFromPrevious: z.number().nullable(),
    changeFromFirst: z.number().nullable(),
    sincePrevious: changeVerdict,
    sinceFirst: changeVerdict,
  })
  .meta({
    id: "MentalHealthAssessmentTrend",
    description:
      "v1.44 — the latest total against the previous and the first administration, classified against the instrument's meaningful-change threshold in its own direction. A change below the threshold is `within_threshold`. Server-computed over the whole history, not the page.",
  });

const assessmentListRow = assessmentRow
  .extend({
    source: z
      .string()
      .describe(
        "Where the administration came from: `WEB`, `IOS` or `APPLE_HEALTH`, as on the detail read. Decode unknown values leniently.",
      ),
    itemsUnavailable: z
      .boolean()
      .describe(
        'The detail read\'s own verdict, without its answers: true when the detail read would answer `items: null`, for a score-only `APPLE_HEALTH` row whose answers were never shared or a row whose answers no longer decrypt. Lets a history say "answers not shared" without a detail read per row.',
      ),
  })
  .meta({
    id: "MentalHealthAssessmentListRow",
    description:
      "One row of the screener history: the administration plus `source` and `itemsUnavailable`. No item answer.",
  });

const listResponse = z
  .object({
    assessments: z.array(assessmentListRow),
    trends: z
      .array(assessmentTrend)
      .optional()
      .describe(
        "v1.44 — one per PHQ-9 / GAD-7 / WHO-5 with at least one administration. Absent on older servers.",
      ),
  })
  .meta({ id: "ListMentalHealthAssessmentsResponse" });

const detailResponse = z
  .object({ assessment: assessmentDetail })
  .meta({ id: "GetMentalHealthAssessmentResponse" });

const questionnaireWordingQuery = questionnaireWordingQuerySchema.meta({
  id: "GetQuestionnaireWordingQuery",
  description: "The app language to read the questionnaires in.",
});

const answerLabels = z
  .record(z.string(), z.string())
  .describe("Answer labels, keyed by the score each one carries.");

const questionnaireWording = z
  .object({
    validated: z
      .boolean()
      .describe(
        "True for a published validated version (or the original), reproduced word for word. False for HealthLog's own translation; say so beside it and offer the English original.",
      ),
    source: z
      .string()
      .optional()
      .describe(
        "The published version reproduced, where it was read from and its terms of use. Present exactly when `validated` is true.",
      ),
    attribution: z
      .string()
      .describe(
        "The credit and licence line the instrument requires, on a validated text and on HealthLog's own translation alike. A client must show it unchanged with the questionnaire and with its result; it stays in English in every language.",
      ),
    stems: z
      .record(z.string(), z.string())
      .describe(
        "The text the form prints above its items: `period` for PHQ9, GAD7 and WHO5; for SCI `night` (items 1 to 4), `impact` (items 5 to 7) and `finally` (item 8).",
      ),
    items: z
      .array(z.string())
      .describe("The scored items, in the order the answers are submitted."),
    anchors: z
      .record(z.string(), answerLabels)
      .describe(
        "Answer labels per anchor group: `all` for PHQ9, GAD7 and WHO5; for SCI `duration` (items 1 to 2), `nights` (item 3), `quality` (item 4), `impact` (items 5 to 7) and `problemDuration` (item 8). Show the answers of WHO5 and SCI from the highest score down, those of PHQ9 and GAD7 from 0 up, as the source forms do. Submit the key of the chosen answer, which is its score, never the position on screen.",
      ),
    functional: z
      .object({ title: z.string(), anchors: answerLabels })
      .optional()
      .describe("The unscored follow-up question. PHQ9 only."),
  })
  .meta({
    id: "QuestionnaireWording",
    description:
      "The text of one questionnaire in one language. Show it unchanged: a reworded item measures something else.",
  });

const questionnaireWordingFile = z
  .object({
    language: z
      .enum(locales)
      .describe(
        "The language the text is in. It differs from the requested `locale` where HealthLog has no text for that language yet: `zh-CN` answers `en`.",
      ),
    instruments: z.object({
      PHQ9: questionnaireWording,
      GAD7: questionnaireWording,
      WHO5: questionnaireWording,
      SCI: questionnaireWording,
    }),
  })
  .meta({ id: "QuestionnaireWordingFile" });

export const mentalHealthPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/mental-health/assessments": {
    get: {
      tags: ["Mental health"],
      summary: "List the caller's screener history",
      description:
        "Returns PHQ-9 / GAD-7 / WHO-5 / SCI administrations (newest first). Totals + bands + flags only; raw item answers are never returned.",
      requestParams: { query: listMentalHealthAssessmentsQuery },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Screener history.",
          content: {
            "application/json": {
              schema: listEnvelope(
                listResponse,
                "ListMentalHealthAssessmentsEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    post: {
      tags: ["Mental health"],
      summary: "Record a completed screener",
      description:
        "Stores one administration (item answers encrypted) and writes the derived total as a server-owned PHQ9_SCORE / GAD7_SCORE / WHO5_SCORE / SCI_SCORE measurement (source COMPUTED — never client-writable). WHO-5 and SCI totals run HIGHER = better; their follow-up thresholds point downwards (≤ 50 / ≤ 16). On a positive PHQ-9 item-9 the response carries the locale-aware crisis-resource set.\n\n" +
        "The projection row is written unconditionally: a screener whose own total is missing from the record would be an inconsistency. It is stored with the measurements and belongs to `mind` like the screener itself, so a grant over `measurements` alone does not read it.",
      parameters: [idempotencyKeyParameter],
      requestBody: {
        content: {
          "application/json": { schema: createMentalHealthAssessmentRequest },
        },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(),
        "201": {
          description: "Assessment recorded.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                createResponse,
                "CreateMentalHealthAssessmentEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/mental-health/wording": {
    get: {
      tags: ["Mental health"],
      summary: "Read the questionnaires' text in one language",
      description:
        "The stems, items and answers of the PHQ-9, GAD-7, WHO-5 and SCI, the same text the web check-in shows, so a client can offer the check-in without carrying the questionnaires itself. Each entry says whether it is validated and names its source. `locale` is required and must be an app language; anything else is a 422. Access is that of the screener history: the mental-health module of the record, and READ on `mind` for a shared record. The text holds nothing of the record and changes only with the server version.\n\n" +
        "SAFETY: any answer above 0 on the PHQ-9's `items[8]` must show the crisis card, whatever the total and ahead of the result. Its data is `crisis` in the answer to `POST /api/mental-health/assessments`; offline, or when that request fails, the client shows the numbers it carries itself. Send the app language with its region as `locale` on that POST, never this answer's `language`: it says `en` to a Chinese reader and names no country, so the wrong numbers would come back.",
      requestParams: { query: questionnaireWordingQuery },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The questionnaires in one language.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                questionnaireWordingFile,
                "GetQuestionnaireWordingEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/mental-health/assessments/{id}": {
    get: {
      tags: ["Mental health"],
      summary: "Read one administration with its decrypted answers",
      description:
        "Returns a single screener administration including the decrypted per-item answers (and the PHQ-9's unscored functional follow-up when answered) — the one surface that reads them back. When the stored blob cannot be decrypted the read degrades to `items: null` + `itemsUnavailable: true` instead of failing; the total / band / flag still answer. A soft-deleted or foreign row answers 404.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The administration with its answer breakdown.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                detailResponse,
                "GetMentalHealthAssessmentEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
        ...notFoundResponse("Assessment"),
      },
    },
  },
};
