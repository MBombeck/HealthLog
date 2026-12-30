/**
 * OpenAPI route table for visits (`/api/encounters`) and the address book
 * behind them (`/api/practitioners`).
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`. Request bodies
 * and queries reuse the runtime Zod schemas so the wire contract stays
 * single-source. Response shapes are declared here to mirror the
 * server-authoritative DTOs: the practitioner arrives resolved rather than as
 * an id, the links arrive with a label and a date, and the appointment's next
 * due instant arrives computed. A client renders these, it never rebuilds them.
 *
 * Note what is NOT here: the reminder `origin` enum is unchanged. A booked
 * visit mints a reminder with a third origin value internally, and that value
 * reaches no response, because every preventive-care read excludes it. The
 * published contract stays at two members deliberately.
 */
import { withRelated } from "./relation-links";
import type { ZodOpenApiObject } from "zod-openapi";
import { z } from "zod/v4";

import {
  encounterCreateSchema,
  encounterUpdateSchema,
  encounterListQuerySchema,
  encounterSuggestQuerySchema,
  encounterLinkSchema,
  encounterStatusEnum,
  encounterKindEnum,
  lateralityEnum,
  procedureListQuerySchema,
} from "@/lib/validations/encounters";
import {
  practitionerCreateSchema,
  practitionerUpdateSchema,
  practitionerListQuerySchema,
} from "@/lib/validations/practitioners";
import { bodySiteQuerySchema } from "@/lib/validations/body-sites";
import { PREPARATION_BASES } from "@/lib/encounters/preparation";
import {
  encounterQuestionCreateSchema,
  encounterQuestionUpdateSchema,
} from "@/lib/validations/encounter-questions";
import {
  illnessLifecycleEnum,
  illnessTypeEnum,
} from "@/lib/validations/illness";

import {
  dataEnvelope,
  deletedInHealthLogResponse,
  errorEnvelope,
  idempotencyKeyParameter,
  idempotentWrite,
  listEnvelope,
  recordRefusal,
  recordWriteRateLimitResponse,
  stdResponses,
  notFoundResponse,
} from "./shared";

// `.meta()` CLONES in Zod 4 rather than annotating in place, so the returned
// schema has to be captured and referenced. A bare `schema.meta({...})`
// statement registers nothing and the component id it names never reaches the
// emitted document.
const createEncounterRequest = encounterCreateSchema.meta({
  id: "CreateEncounterRequest",
  description:
    "File a visit, or book one. `occurredAt` is the only required field — a visit saves with a date and nothing else. A future instant with `status: PLANNED` books an appointment and mints exactly one reminder for it. `reason`, `outcome` and `bodySite` are encrypted at rest. `kind: PROCEDURE` marks a procedure or surgery; `bodySite` (free text) and `laterality` (LEFT / RIGHT / BOTH, null when not stated) say where, and are accepted on any kind. The three id arrays pre-link documents, lab results and condition episodes; an id naming nothing the caller owns is dropped rather than refused, so a link never blocks a save.",
});

const updateEncounterRequest = encounterUpdateSchema.meta({
  id: "UpdateEncounterRequest",
  description:
    "Partial edit of a visit; an omitted key leaves the column untouched, and a body naming nothing is a 422. Moving `occurredAt` re-anchors the appointment reminder the visit already owns and never mints a second. Moving `status` to DONE closes the checkup named by `reminderId`, on the transition only. CANCELLED and NO_SHOW stop the reminder without deleting the row. A present id array replaces that link family, empty array included. Switching an existing visit to `kind: PROCEDURE` is an ordinary edit of this kind; nothing has to be entered again. `questions` replaces the whole list in order: an entry keeps its row by `id`, or without one by exactly the same text, and a question left out is removed. `questionsRevision`, the list it was edited from, is required with it: `questions` alone is a 422 `encounter.invalid`, a stale revision a 409 `encounter.questions-changed`, and nothing of the edit is saved either way. The list is writable while the visit is PLANNED before or after the edit, else 409 `encounter.questions-locked`, unless it is the stored list unchanged.",
});

const listEncountersQuery = encounterListQuerySchema.meta({
  id: "ListEncountersQuery",
  description:
    "Window and filters for the visit list: `from` / `to` (ISO-8601 instants), `status`, `practitionerId`, `episodeId` (only visits filed against that condition episode — the condition side of the link, and the only direction it is offered in), and `limit` (1–200, default 100).",
});

const suggestEncounterQuery = encounterSuggestQuerySchema.meta({
  id: "SuggestEncounterQuery",
  description:
    "The date to resolve around, as an ISO-8601 instant with an offset. A document uses `reportDate ?? documentDate`; a lab panel uses `takenAt`.",
});

const encounterLinkRequest = encounterLinkSchema.meta({
  id: "EncounterLinkRequest",
  description:
    "Targets to file against, or unfile from, a visit. Idempotent in both directions and capped at 100 ids. Ids naming nothing the caller owns come back in `unknown` rather than failing the request.",
});

const listProceduresQuery = procedureListQuerySchema.meta({
  id: "ListProceduresQuery",
  description:
    "Filters for the procedure history. `q` must match every word, case- and accent-insensitively, somewhere in the body site, the side (English or the record owner's language) or the reason. `laterality` filters the side exactly. Both run server-side after the decrypt, because the body site is encrypted at rest.",
});

const createPractitionerRequest = practitionerCreateSchema.meta({
  id: "CreatePractitionerRequest",
  description:
    "Add a doctor or practice to the caller's own address book. `name` is the only required field and is stored as queryable plaintext so the picker can search and sort it; `note` is encrypted at rest. `specialty` is free text rather than an enum. Nothing is unique across accounts.",
});

const updatePractitionerRequest = practitionerUpdateSchema.meta({
  id: "UpdatePractitionerRequest",
  description:
    "Partial edit; an omitted key leaves the column untouched, an explicit null clears it, and a body naming nothing is a 422.",
});

const listPractitionersQuery = practitionerListQuerySchema.meta({
  id: "ListPractitionersQuery",
  description:
    "Query params for the address book: `q` (case-insensitive substring of the name OR the practice — a person looks one up by whichever of the two they remember) and `limit` (1–200, default 100). Name-ordered.",
});

export const practitioner = z
  .object({
    id: z.string(),
    name: z.string(),
    specialty: z.string().nullable(),
    practice: z.string().nullable(),
    location: z.string().nullable(),
    phone: z.string().nullable(),
    note: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({
    id: "Practitioner",
    description:
      "One entry in the caller's address book. `note` is the decrypted free text, or null on a key-rotation gap — fail-soft, never a 500.",
  });

const practitionerSuggestions = z
  .object({
    practices: z.array(
      z.object({
        practice: z.string(),
        location: z.string().nullable(),
        phone: z.string().nullable(),
      }),
    ),
    specialties: z.array(z.string()),
  })
  .meta({
    id: "PractitionerSuggestions",
    description:
      "The practices and specialties the caller's address book already holds, newest first, at most 50 of each. A practice is listed once however it was cased or spaced, with the address and phone of the newest entry that has them, decrypted. An entry saved under its name alone counts as a practice when it has an address. On the caller's own record, the caller's entries come first, then those of the address books shared with the caller for reading (a live grant of at least READ covering the `profile` section, on a record not pending deletion). A delegate inside another record gets that record's entries alone.",
  });

export const linkedTarget = z
  .object({
    id: z.string(),
    label: z.string().nullable(),
    date: z.string().nullable(),
    redacted: z.boolean(),
  })
  .meta({
    id: "EncounterLinkedTarget",
    description:
      "One thing filed against a visit, resolved. The label and date are computed server-side from the target itself — a document's title and filing date, a lab result's panel and analyte and draw date, a condition's label and onset — so the client never re-derives them and the two cannot drift. Both go null together, with `redacted: true`, when the caller's grant does not cover the target's own domain: a visit lives in the health background but points at the vault, the labs and the illness journal, and a grant that opened only the first was never consent for the names in the other three. The link itself is still listed — the caller may know the visit produced a lab result — and `redacted` is what tells a withheld name apart from a target that simply has no date.",
  });

const encounterLinks = z
  .object({
    documents: z.array(linkedTarget),
    labResults: z.array(linkedTarget),
    conditions: z.array(linkedTarget),
  })
  .meta({
    id: "EncounterLinks",
    description:
      "The three link families of one visit, each ordered by when it was filed. Present on BOTH the list and the detail: a card shows counts of what the visit produced, and an edit opened from a list row seeds its pickers from that row — a list without them would make the first read zero and the second unfile everything on save. The list resolves them in three grouped queries for the whole page, not three per row.",
  });

const skipReport = z
  .object({
    catalogueKeys: z.array(
      z.object({
        catalogue: z.string(),
        key: z.string(),
        links: z.number(),
      }),
    ),
    links: z.number(),
  })
  .meta({
    id: "EncounterSkipReport",
    description:
      "What the write could not do, named. `links: 0` with an empty list is the ordinary answer. Anything else is a side effect the caller's grant did not reach — today only `checkupClosure`, the closing of a preventive-care checkup, which is a measurements-domain write a health-background delegate cannot perform. The visit still saves; the checkup stays due and the response says so, because somebody who believes a checkup was closed will not look at it again.",
  });

const preparationAnchor = z
  .object({
    id: z.string(),
    occurredAt: z.string(),
    kind: encounterKindEnum,
    practitionerName: z.string().nullable(),
    specialty: z.string().nullable(),
  })
  .meta({
    id: "EncounterPreparationAnchor",
    description:
      "The earlier visit the window starts at: its id, instant and kind, and the practitioner's name and specialty as they read now.",
  });

const encounterPreparation = z
  .object({
    from: z
      .string()
      .describe(
        "First day of the window, `YYYY-MM-DD` on the record's own calendar: the day of `since`, or 90 days before today on `default`. Never more than 730 days back from `to`, both days counted: the longest window the health-report export covers (see `capped`).",
      ),
    to: z
      .string()
      .describe(
        "The booked visit's own day, `YYYY-MM-DD` on the same calendar as `from` (the record's, not the reader's). A report window offered for the appointment ends here.",
      ),
    basis: z
      .enum(PREPARATION_BASES)
      .describe(
        "The rule that chose `from`, first match wins over the visits that took place (DONE) before this one: `practitioner` (the last visit with the same practitioner), `specialty` (the last visit with a practitioner of the same specialty, compared without case or extra spaces), `kind` (the last visit of the same kind, for ROUTINE, PREVENTIVE and THERAPY only), `default` (none matched: the last 90 days).",
      ),
    since: preparationAnchor.nullable(),
    capped: z
      .boolean()
      .describe(
        "True when `since` lies further back than a health report covers, so `from` is the first day of the last 730 days ending on `to` instead of the day of `since`. A client says the window covers the last two years rather than everything since that visit; a report for `from` to `to` is the one the export builds.",
      ),
  })
  .meta({
    id: "EncounterPreparation",
    description:
      "The window before a booked visit, resolved server-side: where the visit preparation and the doctor report offered for the appointment start, and why there. Never the last visit of any kind, which is how a dermatology appointment was offered a week of data from an internist visit. A client shows `from` with its reason and lets the person change the dates; it does not recompute the rule.",
  });

const encounterSeriesRef = z
  .object({
    id: z.string(),
    title: z.string().nullable(),
    sessionNumber: z
      .number()
      .int()
      .nullable()
      .describe(
        "This visit's place in the series, 1-based in time order, counting only sessions that took place or are booked. Null for a cancelled or missed one.",
      ),
    plannedSessions: z.number().int().nullable(),
  })
  .meta({
    id: "EncounterSeriesRef",
    description:
      'The treatment series a visit is one session of (v1.50), resolved: its title (decrypted, null on a key-rotation gap), the session\'s number and the planned count, so a client renders "session 3 of 6" without counting.',
  });

const questionItem = z
  .object({
    id: z.string(),
    text: z.string(),
    done: z.boolean(),
  })
  .meta({
    id: "EncounterQuestion",
    description:
      "One question the person wrote down for a visit. `id` stays the same for as long as the question exists.",
  });

const encounterQuestions = z
  .array(questionItem)
  .describe("In the person's order, at most 50.");
const questionsRevision = z
  .string()
  .describe(
    "Opaque; compare for equality only. Changes with every change of the list.",
  );

const encounterQuestionList = z
  .object({ questions: encounterQuestions, questionsRevision })
  .meta({ id: "EncounterQuestionList" });

const encounterQuestionResult = encounterQuestionList
  .extend({ question: questionItem })
  .meta({
    id: "EncounterQuestionResult",
    description:
      "The written question and the whole list after the write, which is how the questions of another device arrive.",
  });

const createQuestionRequest = encounterQuestionCreateSchema.meta({
  id: "CreateEncounterQuestionRequest",
  description:
    "One question: `text` of 1 to 500 UTF-16 units after trimming, line breaks kept. `index` places it (0 is first); without one, or past the end, it goes last. `externalId` is the client's own stable id for the question, at most once per visit.",
});

const updateQuestionRequest = encounterQuestionUpdateSchema.meta({
  id: "UpdateEncounterQuestionRequest",
  description:
    "Any of `text`, `done` and `index`, at least one. What is left out stays, so two devices changing different fields of one question both keep their change. `index` moves this question only.",
});

export const encounter = z
  .object({
    id: z.string(),
    occurredAt: z.string(),
    status: encounterStatusEnum,
    kind: encounterKindEnum,
    practitioner: practitioner.nullable(),
    reason: z.string().nullable(),
    outcome: z.string().nullable(),
    bodySite: z.string().nullable(),
    laterality: lateralityEnum.nullable(),
    reminderNextDueAt: z.string().nullable(),
    questions: encounterQuestions.optional(),
    questionsRevision: questionsRevision.optional(),
    links: encounterLinks.optional(),
    skipped: skipReport.optional(),
    preparation: encounterPreparation
      .nullable()
      .optional()
      .describe(
        "On the list read only (`GET /api/encounters`): the window before this visit when it is booked (PLANNED, upcoming), null on every other row. Absent on the detail and on write responses.",
      ),
    series: encounterSeriesRef
      .nullable()
      .optional()
      .describe(
        "The treatment series this visit belongs to, null when none. Present on the list, the detail, the procedure history, the series detail and every write response.",
      ),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({
    id: "Encounter",
    description:
      "One contact with the healthcare system: a visit that happened, or one that is booked. `practitioner` is resolved rather than an id. `reason`, `outcome` and `bodySite` are the decrypted free text (null on a key-rotation gap). `kind: PROCEDURE` marks a procedure or surgery, and `bodySite` with `laterality` say where; both are carried on every kind so switching a visit's kind away and back loses nothing. `reminderNextDueAt` is the server-computed instant a booked appointment next nudges: the day before at the hour of the visit, or two hours before when it was booked less than a day ahead. It is null for a visit that already happened, whose one-shot reminder is spent, or that was booked too late for one. `questions` and `questionsRevision` are on the list, the detail and every write response, and absent on the procedure history and a series' sessions: absent means not loaded, not that there are none.",
  });

const encounterList = z
  .object({
    upcoming: z.array(encounter),
    past: z.array(encounter),
  })
  .meta({
    id: "EncounterList",
    description:
      "Visits split server-side rather than client-side. `upcoming` reads soonest-first and `past` reads newest-first — opposite directions, resolved once here so the ordering lives in one place.",
  });

const bodySiteFacet = z
  .object({
    bodySite: z.string(),
    laterality: lateralityEnum.nullable(),
    count: z.number().int(),
  })
  .meta({
    id: "BodySiteFacet",
    description:
      "One body site and side in the procedure history, with how many procedures carry it. Keyed case- and space-insensitively; `bodySite` is the first spelling seen.",
  });

const procedureList = z
  .object({
    procedures: z.array(encounter),
    bodySites: z.array(bodySiteFacet),
    total: z.number().int(),
  })
  .meta({
    id: "ProcedureList",
    description:
      "The procedure history. `procedures` is the filtered list, newest first. `bodySites` and `total` are computed over the whole history before the filter, so the filter choices never shrink to the one just picked.",
  });

const bodySitesQuery = bodySiteQuerySchema.meta({
  id: "BodySitesQuery",
  description:
    "Without `site`: only the list of sites. With `site`: also what is filed there. `site` is compared to the whole stored site, case- and accent-insensitively, after the decrypt; it names a site from the list rather than searching words. `laterality` narrows to one side and needs `site`; LEFT and RIGHT include records on BOTH sides, and a record whose side was never stated is left out once a side is picked.",
});

const bodySiteSide = z
  .object({
    laterality: lateralityEnum.nullable(),
    count: z.number().int(),
  })
  .meta({
    id: "BodySiteSide",
    description:
      "How many records sit on one side of a site. `laterality: null` counts the records whose side was not stated.",
  });

const bodySite = z
  .object({
    bodySite: z.string(),
    procedures: z.number().int(),
    conditions: z.number().int(),
    sides: z.array(bodySiteSide),
  })
  .meta({
    id: "BodySite",
    description:
      "One body site the record holds, across visits (procedures, mostly) and conditions. Keyed case-, accent- and space-insensitively; `bodySite` is the first spelling met, newest record first. `conditions` is 0 when the caller may not read conditions.",
  });

const bodySiteCondition = z
  .object({
    id: z.string(),
    label: z.string(),
    type: illnessTypeEnum,
    lifecycle: illnessLifecycleEnum,
    onsetAt: z.string(),
    resolvedAt: z.string().nullable(),
    bodySite: z.string().nullable(),
    laterality: lateralityEnum.nullable(),
    links: z.object({
      documents: z.array(linkedTarget),
      visits: z.array(linkedTarget),
    }),
  })
  .meta({
    id: "BodySiteCondition",
    description:
      "A condition at the picked site, with the documents filed against it and the visits it was linked to. No note: that is read on the condition itself. A document link comes back with `redacted: true` and no label or date when the caller's grant does not cover documents.",
  });

const bodySiteList = z
  .object({
    sites: z.array(bodySite),
    selection: z
      .object({
        bodySite: z.string(),
        laterality: lateralityEnum.nullable(),
        visits: z.array(encounter),
        conditions: z.array(bodySiteCondition).nullable(),
      })
      .optional(),
  })
  .meta({
    id: "BodySiteList",
    description:
      "The record's body sites, most records first, and with `site` the visits and conditions filed there, each newest first with its links. `selection.conditions` is null (not empty) when the caller may not read conditions in this record or the record has the illness module off. Links into a section the caller's grant does not cover carry `redacted: true` and no label.",
  });

const suggestionCandidate = z
  .object({
    id: z.string(),
    occurredAt: z.string(),
    status: encounterStatusEnum,
    kind: encounterKindEnum,
    practitionerName: z.string().nullable(),
  })
  .meta({
    id: "EncounterSuggestionCandidate",
    description:
      "One visit a record might belong to, resolved far enough to render a row without a second round trip. `practitionerName` is null when the visit names no practice, which is an absence rather than a gap.",
  });

const encounterSuggestion = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("one"), encounter: suggestionCandidate }),
    z.object({
      kind: z.literal("many"),
      encounters: z.array(suggestionCandidate),
    }),
    z.object({ kind: z.literal("none") }),
  ])
  .meta({
    id: "EncounterSuggestion",
    description:
      "The verdict, as a shape rather than a best guess. There is deliberately no field on the `many` arm a client could read as a pre-selection: collapsing two candidates into one is the failure this union exists to make impossible.",
  });

const encounterNotFound = {
  "404": {
    description: "Visit not found (or owned by another user).",
    content: { "application/json": { schema: errorEnvelope } },
  },
} as const;

const practitionerNotFound = {
  "404": {
    description: "Practitioner not found (or owned by another user).",
    content: { "application/json": { schema: errorEnvelope } },
  },
} as const;

const idPath = { path: z.object({ id: z.string() }) };
const questionPath = {
  path: z.object({ id: z.string(), questionId: z.string() }),
};
const questionsLocked = {
  "409": {
    description:
      "The visit is not PLANNED (`encounter.questions-locked`): its questions stay as they are.",
    content: { "application/json": { schema: errorEnvelope } },
  },
} as const;

export const encounterPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/encounters": {
    get: {
      tags: ["Records"],
      summary: "List visits",
      description:
        "Returns the caller's live visits, split into `upcoming` (soonest first) and `past` (newest first). `limit` and `offset` apply to each list; `meta.truncated` is true when either list has rows past this page, so a client reads the next `offset` until it is false. Soft-deleted visits are excluded.",
      requestParams: { query: listEncountersQuery },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The caller's visits.",
          content: {
            "application/json": {
              schema: listEnvelope(encounterList, "ListEncountersEnvelope"),
            },
          },
        },
        ...stdResponses,
      },
    },
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Records"],
      summary: "File or book a visit",
      description:
        "Creates one visit. A future instant with `status: PLANNED` books an appointment and mints its reminder; a past instant with `status: DONE` and a `reminderId` closes that checkup. Claiming both is a 422 — a visit that has not happened cannot have closed anything. Honours `Idempotency-Key`. Audits as `encounter.visit.create`.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: createEncounterRequest } },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(),
        "201": {
          description: "Visit filed.",
          content: {
            "application/json": {
              schema: dataEnvelope(encounter, "CreateEncounterEnvelope"),
            },
          },
        },
        ...stdResponses,
        ...recordWriteRateLimitResponse,
        ...notFoundResponse(
          "A practitioner, treatment series or checkup the body links",
          "encounter.practitioner-not-found",
          "encounter.series-not-found",
          "encounter.reminder-not-found",
        ),
      },
    },
  },
  "/api/encounters/procedures": {
    get: {
      tags: ["Records"],
      summary: "List procedures and surgeries",
      description:
        "The caller's procedure and surgery history: every live visit of kind PROCEDURE with status DONE, newest first, bounded at 500. Planned, cancelled and missed procedures are not in it; a booked one stays in the visit list's `upcoming` half. Read at the same section and level as the visit list.",
      requestParams: { query: listProceduresQuery },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The procedure history.",
          content: {
            "application/json": {
              schema: dataEnvelope(procedureList, "ListProceduresEnvelope"),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/body-sites": {
    get: {
      tags: ["Records"],
      summary: "List body sites, or what is filed at one",
      description:
        "The body sites the record holds, across visits and conditions, and with `site` the visits and conditions filed at that site with their linked documents, lab results and visits. The same list serves as suggestions for a body-site field, so a site is written the same way twice. Body sites are encrypted at rest, so grouping and matching run server-side after the decrypt, over at most 500 rows per kind. Read at the same section and level as the visit list; conditions join only when the caller may read the illness section and the record has the illness module on.",
      requestParams: { query: bodySitesQuery },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The body sites, and the selection when one was named.",
          content: {
            "application/json": {
              schema: dataEnvelope(bodySiteList, "ListBodySitesEnvelope"),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/encounters/suggest": {
    get: {
      tags: ["Records"],
      summary: "Which visit does a record dated around this day belong to?",
      description:
        "Resolves the caller's live DONE or PLANNED visits within ±7 days of `anchor` into a verdict, so the three capture moments that ask the question — a document arriving, a lab panel committed from an extraction, a lab panel typed by hand — all read the same answer. `one` means pre-select it visibly with one undo; `many` means offer a picker with NOTHING pre-selected, because pre-selecting the first of two teaches a person to stop reading suggestions; `none` means offer nothing at all. Cancelled visits and no-shows are never candidates: neither happened, so neither produced the record being filed. No AI provider is involved and none is required.",
      requestParams: { query: suggestEncounterQuery },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The verdict.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                encounterSuggestion,
                "SuggestEncounterEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/encounters/{id}": {
    get: {
      tags: ["Records"],
      summary: "Read a single visit",
      description:
        "Returns the visit with its three link families resolved. Owner-scoped; a cross-user or tombstoned id 404s.",
      requestParams: idPath,
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The visit.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                withRelated(encounter),
                "GetEncounterEnvelope",
              ),
            },
          },
        },
        ...encounterNotFound,
        ...stdResponses,
      },
    },
    patch: {
      tags: ["Records"],
      summary: "Edit a visit",
      description:
        "Partial edit; omitted fields are left untouched. Audits as `encounter.visit.update`. Owner-scoped.",
      requestParams: idPath,
      requestBody: {
        required: true,
        content: { "application/json": { schema: updateEncounterRequest } },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Visit updated.",
          content: {
            "application/json": {
              schema: dataEnvelope(encounter, "UpdateEncounterEnvelope"),
            },
          },
        },
        "409": {
          description:
            "The body names `questions` and the list changed since `questionsRevision` (`encounter.questions-changed`), or the visit is not PLANNED before or after the edit (`encounter.questions-locked`). Nothing was saved.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...encounterNotFound,
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Records"],
      summary: "Soft-delete a visit",
      description:
        "Stamps `deletedAt` and retires the visit's own appointment reminder with it — never a checkup the visit closed, which belongs to the preventive-care list and outlives it. Idempotent. Audits as `encounter.visit.delete`.",
      requestParams: idPath,
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Soft-deleted.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ deleted: z.boolean() }),
                "DeleteEncounterEnvelope",
              ),
            },
          },
        },
        ...encounterNotFound,
        ...stdResponses,
      },
    },
  },
  "/api/encounters/{id}/questions": {
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Records"],
      summary: "Add a question to a planned visit",
      description:
        "Writes down one question the person wants to ask. The app and the server never write one themselves, and no language model reads them. The text is encrypted at rest. A 51st question is a 422 `encounter.questions-limit`. Honours `Idempotency-Key`, whose cached answer lasts a day. A body with an `externalId` the visit already holds stores nothing, however late it comes, and is a 200 with the question and the list as they stand now, also on a visit that is over or full. One that names a question deleted since is a 410 `encounter.question.deleted_in_healthlog` and stores nothing. Audits as `encounter.questions.update` with ids and a count, never the text. MANAGE on the health background, like the visit edit.",
      requestParams: idPath,
      requestBody: {
        required: true,
        content: { "application/json": { schema: createQuestionRequest } },
      },
      responses: {
        ...recordRefusal(),
        "409": {
          ...idempotentWrite()["409"],
          description:
            "The visit is not PLANNED (`encounter.questions-locked`), or a request with this `Idempotency-Key` is still in progress (`X-Idempotent-Replay: false`; retry shortly). A refusal is replayed under its key for a day, so a new try takes a new key.",
        },
        ...deletedInHealthLogResponse(
          "encounter.question.deleted_in_healthlog",
        ),
        "200": {
          description:
            "The visit already held a question with this `externalId`; nothing was written.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                encounterQuestionResult,
                "RepeatEncounterQuestionEnvelope",
              ),
            },
          },
        },
        "201": {
          description: "Question added.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                encounterQuestionResult,
                "CreateEncounterQuestionEnvelope",
              ),
            },
          },
        },
        ...encounterNotFound,
        ...stdResponses,
        ...recordWriteRateLimitResponse,
      },
    },
  },
  "/api/encounters/{id}/questions/{questionId}": {
    patch: {
      tags: ["Records"],
      summary: "Change one question of a planned visit",
      description:
        "Changes the named fields of one question. Two devices changing different questions, or different fields of one, both keep their change; for the same field the last write wins. A question removed elsewhere is a 404 `encounter.question-not-found`.",
      requestParams: questionPath,
      requestBody: {
        required: true,
        content: { "application/json": { schema: updateQuestionRequest } },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Question changed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                encounterQuestionResult,
                "UpdateEncounterQuestionEnvelope",
              ),
            },
          },
        },
        ...questionsLocked,
        ...encounterNotFound,
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Records"],
      summary: "Remove one question of a planned visit",
      description:
        "Removes the question for good. One that is already gone answers 200 with the list, so a repeat is safe.",
      requestParams: questionPath,
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The questions that remain.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                encounterQuestionList,
                "DeleteEncounterQuestionEnvelope",
              ),
            },
          },
        },
        ...questionsLocked,
        ...encounterNotFound,
        ...stdResponses,
      },
    },
  },
  "/api/encounters/{id}/restore": {
    post: {
      tags: ["Records"],
      summary: "Restore a soft-deleted visit",
      description:
        "Clears the tombstone. The link rows survived the soft delete, so the visit returns with its documents, labs and conditions still filed against it. Its appointment reminder returns only if the appointment is still in the future. Restoring a live visit is a no-op that still succeeds.",
      requestParams: idPath,
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Visit restored.",
          content: {
            "application/json": {
              schema: dataEnvelope(encounter, "RestoreEncounterEnvelope"),
            },
          },
        },
        ...encounterNotFound,
        ...stdResponses,
      },
    },
  },
  "/api/encounters/{id}/links": {
    post: {
      tags: ["Records"],
      summary: "File targets against a visit",
      description:
        "Adds links. Idempotent: a pair that already exists succeeds and changes nothing. Session-authenticated only, matching document link and unlink. Since v1.43 `targetKind` also takes `medication` and `vaccination`; those links show in the visit's `related` list (`GET /api/encounters/{id}`), not in `links`.",
      requestParams: idPath,
      requestBody: {
        required: true,
        content: { "application/json": { schema: encounterLinkRequest } },
      },
      responses: {
        "200": {
          description: "The visit's links after the change.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  links: encounterLinks,
                  unknown: z.array(z.string()),
                }),
                "LinkEncounterEnvelope",
              ),
            },
          },
        },
        ...encounterNotFound,
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Records"],
      summary: "Unfile targets from a visit",
      description:
        "Removes links. Idempotent, and it still works for a target the account has since deleted — refusing would leave a filing nobody can clear.",
      requestParams: idPath,
      requestBody: {
        required: true,
        content: { "application/json": { schema: encounterLinkRequest } },
      },
      responses: {
        "200": {
          description: "The visit's links after the change.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  links: encounterLinks,
                  unknown: z.array(z.string()),
                }),
                "UnlinkEncounterEnvelope",
              ),
            },
          },
        },
        ...encounterNotFound,
        ...stdResponses,
      },
    },
  },
  "/api/practitioners": {
    get: {
      tags: ["Records"],
      summary: "List practitioners",
      description:
        "Returns the caller's address book, name-ordered, with an optional case-insensitive search over name, practice and specialty. Paged with `limit` and `offset`; `meta.truncated` says whether another page exists.",
      requestParams: { query: listPractitionersQuery },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The caller's address book.",
          content: {
            "application/json": {
              schema: listEnvelope(
                z.array(practitioner),
                "ListPractitionersEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Records"],
      summary: "Add a practitioner",
      description:
        "Creates one address-book entry. Honours `Idempotency-Key`. Audits as `practitioner.contact.create`.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: createPractitionerRequest } },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(),
        "201": {
          description: "Practitioner added.",
          content: {
            "application/json": {
              schema: dataEnvelope(practitioner, "CreatePractitionerEnvelope"),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/practitioners/suggestions": {
    get: {
      tags: ["Records"],
      summary: "List practice and specialty suggestions",
      description:
        "What a form adding a practitioner offers back: the distinct practices, each with its address and phone, and the distinct specialties of the caller's address book. The address and phone are encrypted at rest, so the fold runs server-side after the decrypt, over at most 500 own and 500 shared entries. Read at the same section and level as the address book; the shared address books are read by the same rule a switched read of them would pass, and nothing is copied.",
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The suggestions.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                practitionerSuggestions,
                "PractitionerSuggestionsEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/practitioners/{id}": {
    get: {
      tags: ["Records"],
      summary: "Read a single practitioner",
      description:
        "Returns the entry including its decrypted `note`. Owner-scoped; a cross-user or tombstoned id 404s.",
      requestParams: idPath,
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The practitioner.",
          content: {
            "application/json": {
              schema: dataEnvelope(practitioner, "GetPractitionerEnvelope"),
            },
          },
        },
        ...practitionerNotFound,
        ...stdResponses,
      },
    },
    patch: {
      tags: ["Records"],
      summary: "Edit a practitioner",
      description:
        "Partial edit; omitted fields are left untouched. Audits as `practitioner.contact.update`. Owner-scoped.",
      requestParams: idPath,
      requestBody: {
        required: true,
        content: { "application/json": { schema: updatePractitionerRequest } },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Practitioner updated.",
          content: {
            "application/json": {
              schema: dataEnvelope(practitioner, "UpdatePractitionerEnvelope"),
            },
          },
        },
        ...practitionerNotFound,
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Records"],
      summary: "Soft-delete a practitioner",
      description:
        "Stamps `deletedAt`. The entry leaves the address book and the pickers; every live visit and vaccination that named it keeps showing it, and the tombstone is kept while one does. Idempotent. Audits as `practitioner.contact.delete`.",
      requestParams: idPath,
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Soft-deleted.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ deleted: z.boolean() }),
                "DeletePractitionerEnvelope",
              ),
            },
          },
        },
        ...practitionerNotFound,
        ...stdResponses,
      },
    },
  },
  "/api/practitioners/{id}/restore": {
    post: {
      tags: ["Records"],
      summary: "Restore a soft-deleted practitioner",
      description:
        "Clears the tombstone. It does NOT re-attach the visits whose reference was nulled on delete — which visits meant this practice is not recoverable, and guessing would be worse than the gap. Restoring a live entry is a no-op that still succeeds.",
      requestParams: idPath,
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Practitioner restored.",
          content: {
            "application/json": {
              schema: dataEnvelope(practitioner, "RestorePractitionerEnvelope"),
            },
          },
        },
        ...practitionerNotFound,
        ...stdResponses,
      },
    },
  },
};
