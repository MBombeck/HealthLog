/**
 * OpenAPI route table — an Apple Health medication that is one the person
 * already tracks (#2247). Part of the medication route table; aggregated in
 * `../index.ts`.
 */
import type { ZodOpenApiObject } from "zod-openapi";
import { z } from "zod/v4";

import { isoDateTime } from "@/lib/validations/datetime";
import { mergeMedicationSchema } from "@/lib/validations/medication-merge";

import {
  dataEnvelope,
  errorEnvelope,
  idempotencyKeyParameter,
  idempotentWrite,
  recordRefusal,
  stdResponses,
} from "../shared";

const count = () => z.number().int().nonnegative();

const mergePreview = z
  .object({
    moved: count().describe("Doses that move to the medication that stays."),
    joined: count().describe("Doses both medications have; each is kept once."),
    setsAside: z
      .boolean()
      .describe(
        "The merged medication has a plan, stock or note of its own, which no longer applies while it is merged. Separating brings it back.",
      ),
    separableDays: count().describe(
      "For how many days after the merge it can be taken back.",
    ),
  })
  .meta({ id: "MedicationMergePreview" });

const mergeView = z.object({
  dose: z.string().describe("The medication's own dose."),
  candidates: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        dose: z.string(),
        differs: z
          .boolean()
          .describe("Its strength or form is known to be another one."),
      }),
    )
    .describe(
      "What this Apple Health medication can be merged into: the person's own active medications with tracked intake that no other one is merged into. Empty for any other medication.",
    ),
  suggestedId: z
    .string()
    .nullable()
    .describe(
      "The one candidate with the same drug code or the same whole name, and no other code, strength or form, to open the choice on. Never merged without the person.",
    ),
  merged: z
    .object({
      medicationId: z.string(),
      name: z.string(),
      separableUntil: isoDateTime()
        .nullable()
        .describe("Null once the two can no longer be separated."),
      returning: count().describe("Doses it gets back when separated."),
    })
    .nullable()
    .describe(
      "The Apple Health medication merged into this one. Deleting this medication deletes it too.",
    ),
  preview: mergePreview
    .nullable()
    .describe("What confirming would do. Only with `?into=`."),
});

const notFound = {
  description:
    "Medication not found (`medications.merge.notFound`), already merged, or, for the DELETE, not merged or merged too long ago.",
  content: { "application/json": { schema: errorEnvelope } },
};
const refused = {
  description:
    "`medications.merge.notAppleHealth`: only an Apple Health medication can be merged. `medications.merge.target`: `into` is not one of the candidates. `medications.merge.rescue`: the merged one is a rescue medication and `into` is not as-needed. `medications.merge.invalid`: the body does not parse.",
  content: { "application/json": { schema: errorEnvelope } },
};
const conflict = {
  description:
    "Nothing was written. `medications.merge.changed`: the doses are no longer those of the preview, read it again. `medications.merge.importRunning`: a dose import for one of the two is running.",
  content: { "application/json": { schema: errorEnvelope } },
};

export const medicationMergePaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/medications/{id}/merge": {
    get: {
      tags: ["Medications"],
      summary: "What an Apple Health medication can be merged into",
      description:
        "#2247 — the medications an Apple Health medication can stand for, and the ones merged into this medication. The record's owner, or the guardian of a managed profile.",
      requestParams: {
        path: z.object({ id: z.string() }),
        query: z.object({
          into: z
            .string()
            .optional()
            .describe("Adds `preview`: what merging into this one would do."),
        }),
      },
      responses: {
        ...recordRefusal(),
        ...stdResponses,
        "200": {
          description: "The candidates, the merges and the preview.",
          content: {
            "application/json": {
              schema: dataEnvelope(mergeView, "MedicationMergeResponse"),
            },
          },
        },
        "404": notFound,
        "409": conflict,
        "422": refused,
      },
    },
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "Merge an Apple Health medication into one already tracked",
      description:
        "#2247 — `{id}` is the Apple Health medication, `into` the one that stays with its name, plan, stock and reminders. Recorded doses move over: each becomes a new row there and its old row a tombstone in `/api/sync/changes`; a dose both have is kept once. No stock is counted again. `{id}` leaves the medication list and its routes answer 404, but what a phone sends for it still arrives: a create with its `externalSource` and `externalId` answers 200 with the medication that stays, and `POST /api/medications/intake/bulk` and `POST /api/medications/{id}/intake` record on that one under either id.",
      requestParams: { path: z.object({ id: z.string() }) },
      requestBody: {
        required: true,
        content: { "application/json": { schema: mergeMedicationSchema } },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(),
        ...stdResponses,
        "200": {
          description: "Merged. The id is the medication that stays.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ medicationId: z.string() }),
                "MergeMedicationResponse",
              ),
            },
          },
        },
        "404": notFound,
        "409": conflict,
        "422": refused,
      },
    },
    delete: {
      tags: ["Medications"],
      summary: "Separate a merged Apple Health medication again",
      description:
        "#2247 — `{id}` is the merged medication (`merged[].medicationId`). It returns with its own plan, stock and doses, with corrections made since; a dose deleted since stays deleted. Doses Apple Health sent since the merge go to it where it is clear they were its own.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        ...recordRefusal(),
        ...stdResponses,
        "200": {
          description: "Separated. The id is the medication that is back.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ medicationId: z.string() }),
                "SeparateMedicationResponse",
              ),
            },
          },
        },
        "404": notFound,
      },
    },
  },
};
