/**
 * OpenAPI route table for the documents library (`/api/documents/inbound/*`).
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`. The confirm +
 * edit + list request bodies reuse the runtime schemas from
 * `@/lib/validations/inbound-documents` so the wire contract stays
 * single-source.
 *
 * The v1.25.x library inverts the original OCR-inbox: upload is STORE-ONLY and
 * provider-free (a file is always filable, encrypted at rest); AI extraction is
 * a separate, opt-in action on an already-stored document. Extraction
 * reproduces what the document states (stated codes/status only) into a staging
 * area — it never interprets or diagnoses. Nothing reaches the structured
 * stores until the confirm route commits the user's approvals; a low-confidence
 * fact fails closed.
 */
import { aiJobFailure } from "./ai-job-failures";
import { withRelated } from "./relation-links";
import type { ZodOpenApiObject } from "zod-openapi";
import { z } from "zod/v4";

import {
  documentBulkSchema,
  documentChatRequestSchema,
  documentUpdateSchema,
  inboundConfirmSchema,
  inboundFactEditSchema,
  DOCUMENT_SOURCE_ID_MAX,
  DOCUMENT_SOURCE_INSTANCE_MAX,
  DOCUMENT_SOURCE_SYSTEMS,
  DOCUMENT_UPLOAD_SOURCE_SYSTEMS,
  DOCUMENT_SUMMARY_STATES,
  INBOUND_DOCUMENT_KINDS,
  INBOUND_DOCUMENT_STATUSES,
} from "@/lib/validations/inbound-documents";
import {
  DOCUMENTS_LAYOUT_ARRANGEMENTS,
  DOCUMENTS_LAYOUT_VIEWS,
} from "@/lib/documents/documents-layout";

import {
  aiExtractionRefusalDescription,
  aiExtractionRefusals,
} from "./ai-extraction-refusals";
import { aiRunAccepted, preferRespondAsyncParameter } from "./ai-run-accepted";
import { aiCapabilityState } from "./profile";
import {
  dataEnvelope,
  errorEnvelope,
  idempotencyKeyParameter,
  idempotentWrite,
  listEnvelope,
  MODULE_DISABLED_DESCRIPTION,
  recordRefusal,
  stdResponses,
  notFoundResponse,
} from "./shared";
import { isoDateTime } from "@/lib/validations/datetime";
import { inboundLabValuesExample } from "@/lib/openapi/examples";

const kindEnum = z.enum(INBOUND_DOCUMENT_KINDS);

/**
 * Who may change the vault besides its owner. One sentence on every operation
 * that admits it, so the contract says the same thing everywhere it applies.
 */
const GUARDIAN_VAULT_NOTE =
  "The owner's, and a managed profile's guardian's: a guardian inside the managed record (the session switch, or the per-request account selector on a cookie-equivalent token) acts on that record, the document stays the record's, and the audit row names the guardian. An adult's share is refused at every level, MANAGE included.";

/**
 * The document AI refusals with the sharing refusal on the same 403: these
 * routes act on the record a managed profile's guardian is inside, so they
 * can answer either. One response per status, so the two sentences share it.
 */
const documentAiRefusals = {
  ...aiExtractionRefusals("documentAi"),
  ...recordRefusal(aiExtractionRefusalDescription("documentAi")),
};

/**
 * What a synchronous read answers when the provider call itself failed. A
 * queued read reports the same code on the run instead.
 */
const documentReadFailed = {
  "502": {
    description:
      "The AI provider could not be reached or answered with an error. `meta.errorCode` = `documents.inbound.extractFailed`; the stored document is untouched. Only without `Prefer: respond-async`: a background run fails with this code instead.",
    content: { "application/json": { schema: errorEnvelope } },
  },
};

// ─── Vault presentation (v1.42) ────────────────────────────────────────────

const documentsLayoutSchema = z
  .object({
    version: z.literal(1),
    view: z
      .enum(DOCUMENTS_LAYOUT_VIEWS)
      .describe(
        '`cards` renders the preview-tile grid, `list` one compact row per document. Default "cards".',
      ),
    arrangement: z
      .enum(DOCUMENTS_LAYOUT_ARRANGEMENTS)
      .describe(
        '`stacked` gives every month its own block; `flow` runs the documents across the full width and wraps, with month names inline. Default "flow"; an account that never chose keeps following the default.',
      ),
  })
  .meta({
    id: "DocumentsLayout",
    description:
      "Per-user document vault presentation. Display-only; a client that does not render a vault ignores it.",
  });

const documentsLayoutPutBody = z
  .object({
    version: z.literal(1),
    view: z.enum(DOCUMENTS_LAYOUT_VIEWS).optional(),
    arrangement: z.enum(DOCUMENTS_LAYOUT_ARRANGEMENTS).optional(),
  })
  .strict()
  .meta({
    id: "DocumentsLayoutPutBody",
    description:
      "Either field may be omitted; the stored value is kept for the one left out.",
  });
const statusEnum = z.enum(INBOUND_DOCUMENT_STATUSES);

// ─── Chat about a document — response shapes ──────────────────────────

const documentChatConversationSchema = z
  .object({
    id: z.string(),
    title: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    messageCount: z.number(),
  })
  .meta({ id: "DocumentChatConversation" });

const documentChatMessageSchema = z
  .object({
    id: z.string(),
    role: z.enum(["user", "assistant"]),
    content: z.string(),
    createdAt: z.string(),
    providerType: z.string().nullable(),
    tokensUsed: z.number().nullable(),
    model: z.string().nullable(),
  })
  .meta({ id: "DocumentChatMessage" });

const documentChatDetailSchema = documentChatConversationSchema
  .extend({
    messages: z.array(documentChatMessageSchema),
    summary: z.string().nullable(),
  })
  .meta({ id: "DocumentChatDetail" });

/** One thread in the document's rail: the conversation row the Coach rail reads. */
const documentChatListItemSchema = documentChatConversationSchema
  .extend({
    fenced: z
      .boolean()
      .describe(
        "Always true here: a chat about a document is a fenced thread (no tools, no health snapshot).",
      ),
    attachments: z
      .array(
        z.object({
          documentId: z.string(),
          title: z
            .string()
            .nullable()
            .describe(
              "The attached document's title, falling back to its filename; null when it has neither.",
            ),
        }),
      )
      .optional()
      .describe("The documents the thread is about, as they are now."),
    documentTitle: z
      .string()
      .nullish()
      .describe(
        "The first attached document's title, for a one-line badge; null when none is attached any more.",
      ),
  })
  .meta({ id: "DocumentChatListItem" });

const documentChatListSchema = z
  .object({
    conversations: z.array(documentChatListItemSchema),
    nextCursor: z.string().nullable(),
  })
  .meta({ id: "DocumentChatList" });

// Zod 4's `.meta()` returns a NEW instance carrying the id rather than
// annotating in place, so each annotated schema is bound to a const and the
// route table below references that const — a bare call would register nothing.
const inboundConfirmRequest = inboundConfirmSchema.meta({
  id: "InboundConfirmRequest",
  description:
    "The approve/reject decisions a human made on the review screen. Each names a staged fact by id. Approved facts are committed to the structured stores (labs / conditions / medications) through their normal create paths; rejected facts are discarded. A fact still flagged `needsReview` (below the confidence floor, never edited) cannot be approved — it is reported back as `needsReview`. No `userId` field — it is narrowed from the session; every fact id is re-scoped to the document + caller.",
});

const inboundFactEditRequest = inboundFactEditSchema.meta({
  id: "InboundFactEditRequest",
  description:
    "A correction to a staged fact before approval (fixes OCR / units / dates / codes). Discriminated by `factType` so the edit cannot change the fact's resource type. A successful edit clears `needsReview` — the values become user-asserted.",
});

const documentUpdateRequest = documentUpdateSchema.meta({
  id: "DocumentUpdateRequest",
  description:
    "Metadata edit for a stored document: `title` (user label; null clears it), `kind` (category), `documentDate` (user filing date, YYYY-MM-DD; null clears it), `episodeIds` (REPLACE-SET of condition links — the document's links become exactly this set; an empty array unlinks everything; every id must be a live episode of the caller or the whole request answers 404), `encounterIds` (the same replace-set semantics over the caller's visits), `vaccinationIds` (the same replace-set semantics over the caller's vaccination doses, up to 100 so one childhood record can be filed against a whole primary schedule). At least one field required. No `userId` field — narrowed from the session and fed to the Prisma `where` with the row id.",
});

const documentBulkRequest = documentBulkSchema.meta({
  id: "DocumentBulkRequest",
  description:
    "One bulk action over up to 100 owner-scoped documents: `setKind` (requires `kind`), `linkEpisode` / `unlinkEpisode` (require `episodeId`), `linkEncounter` / `unlinkEncounter` (require `encounterId`), `delete` (tombstone, undo-able for 30 days), `restore` (clear tombstone). Partial failures never abort the batch — see the per-id result array.",
});

const factProvenance = z.object({
  sourceText: z.string(),
  anchored: z.boolean(),
  sourceOffset: z.number().nullable(),
  page: z.number().nullable(),
  confidence: z.number(),
});

const extractedFact = z
  .object({
    id: z.string(),
    factType: z.enum(["CONDITION", "OBSERVATION", "MEDICATION_STATEMENT"]),
    status: z.enum(["PENDING", "APPROVED", "REJECTED"]),
    confidence: z.number(),
    needsReview: z.boolean(),
    data: z
      .record(z.string(), z.unknown())
      .describe(
        "The staged values. v1.51 — an OBSERVATION whose `label` was retyped on review also carries `printedLabel`, the name the document prints; read-only, the confirm remembers it as another spelling of the marker, unless it already answers to a marker or the catalog knows it as another analyte.",
      ),
    provenance: factProvenance,
    committedRecordId: z.string().nullable(),
    committedRecordType: z.string().nullable(),
    biomarkerId: z
      .string()
      .nullable()
      .optional()
      .describe(
        "v1.43, OBSERVATION only — the marker matched automatically (name, alias or catalogue abbreviation); null without a match.",
      ),
    matchKind: z
      .enum(["name", "alias", "catalog"])
      .nullable()
      .optional()
      .describe("v1.43, OBSERVATION only — how `biomarkerId` was found."),
    suggestions: z
      .array(
        z.object({
          biomarkerId: z.string(),
          name: z.string(),
          unit: z.string(),
          matchKind: z.enum(["catalog", "similar"]),
        }),
      )
      .max(3)
      .optional()
      .describe(
        "v1.43, OBSERVATION only — up to three markers to choose from when nothing matched.",
      ),
  })
  .meta({
    id: "ExtractedFact",
    description:
      "One STATED fact transcribed from the document, FHIR-staged (Condition / Observation / MedicationStatement) with per-field provenance + a confidence gate. STATED status only — codes (SNOMED/ICD-10/LOINC/RxNorm/ATC) are present only when the document wrote them; no range-flag, no inferred links. `needsReview` is true when the fact scored below the confidence floor (it cannot be approved until edited).",
  });

const conditionLink = z
  .object({
    episodeId: z.string(),
    name: z.string(),
  })
  .meta({
    id: "DocumentConditionLink",
    description:
      "A link to one of the caller's illness/condition episodes. `name` is the episode's user-facing label.",
  });

const encounterLink = z
  .object({
    encounterId: z.string(),
    kind: z.string(),
    occurredAt: z.string().nullable(),
  })
  .meta({
    id: "DocumentEncounterLink",
    description:
      "A link to one of the caller's visits — \"this letter belongs to that appointment\". `kind` is the visit-kind ENUM CONSTANT rather than a rendered name: unlike a condition label, which is the person's own words, a visit kind is one of eight closed values whose human name the reader's own bundle owns, so publishing the constant is what lets a German reader and an English one each see it named correctly.",
  });

const vaccinationLink = z
  .object({
    vaccinationId: z.string(),
    occurredAt: z.string().nullable(),
    catalogSlug: z.string().nullable(),
    vaccineName: z.string().nullable(),
  })
  .meta({
    id: "DocumentVaccinationLink",
    description:
      "A link to one of the caller's vaccination doses — \"this page records that dose\". `catalogSlug` is the catalogue entry when this release still knows the dose's slug, for the reader's own bundle to name; null is the signal to show `vaccineName`, the person's own wording. The same table the dose's own `/api/vaccinations/{id}/links` writes from the other end.",
  });

const imagingLink = z
  .object({
    examId: z.string(),
    modality: z.string(),
    bodyPart: z.string().nullable(),
    side: z.string().nullable(),
    performedAt: z.string(),
  })
  .meta({
    id: "DocumentImagingLink",
    description:
      "v1.51 — an imaging exam this document is filed against, \"this is that exam's report or picture\". `modality` (`MRI`, `CT`, `X_RAY`, `ULTRASOUND`, `MAMMOGRAPHY`, `OTHER`) and `side` (`LEFT`, `RIGHT`, `BOTH`) are enum constants for the reader's own bundle; treat an unknown modality as OTHER. `bodyPart` is the person's own wording. `performedAt` is the exam day at UTC midnight. Written from the exam's side (`imagingExam.documentIds`); the document only reads it.",
  });

const inboundDocument = z
  .object({
    id: z.string(),
    kind: kindEnum,
    title: z.string().nullable(),
    filename: z.string().nullable(),
    mimeType: z.string(),
    byteSize: z.number(),
    status: statusEnum,
    providerType: z.string().nullable(),
    reportDate: z.string().nullable(),
    documentDate: z.string().nullable(),
    errorReason: z.string().nullable(),
    factCount: z.number(),
    pendingCount: z.number(),
    conditionLinks: z.array(conditionLink),
    encounterLinks: z.array(encounterLink),
    servingClass: z.enum(["inline", "attachment"]),
    hasContentIndex: z.boolean(),
    contentIndexSource: z
      .enum(["vision", "text-ocr", "local-pdf", "local-ocr"])
      .nullable(),
    lastIndexAttemptAt: z.string().nullable(),
    lastIndexOutcome: z
      .enum([
        "local-empty",
        "local-unsupported",
        "decrypt-error",
        "resource-limit",
        "raster-failed",
        "provider-error",
        "pdf-needs-anthropic",
        "empty-transcription",
        "ocr-failed",
      ])
      .nullable(),
    hasThumbnail: z.boolean(),
    aiRun: z
      .object({ id: z.string(), phase: z.enum(["queued", "running"]) })
      .nullable(),
    sourceSystem: z.enum(DOCUMENT_SOURCE_SYSTEMS).nullable(),
    sourceId: z.string().nullable(),
    sourceUrl: z.url().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .meta({
    id: "InboundDocument",
    description:
      "A stored document. The raw bytes are stored encrypted at rest and never returned; this is the metadata + staging summary. `status` is STORED for a freshly uploaded file (no extraction run). `title` is the user label (plaintext); `documentDate` is the user filing date; `reportDate` is the model-transcribed date (null until extraction runs). `servingClass` says how `/original` delivers the file — render inline (`inline`) or download-only (`attachment`); render/download by it, never by MIME guess. `hasContentIndex` is true when the document has a content-search index (auto-indexed on upload); `contentIndexSource` says how that index was produced — `vision` means an AI provider read the original, the other values are provider-free local extractions, and it is null when `hasContentIndex` is false. `lastIndexAttemptAt` is when the most recent index attempt finished (successful or not; null when none ran); `lastIndexOutcome` says why that attempt produced no index, and is null when the attempt succeeded or none ran. `hasThumbnail` is true when a preview thumbnail has been rendered in the background (fetch it from `/api/documents/inbound/{id}/thumbnail`); false means no preview yet or an unsupported type — show a placeholder. `aiRun` is the background AI read working on the document right now (`queued` until a worker takes it, then `running`), or null; it is filled on the list and on the detail read, and null in every other response. Poll it at `GET /api/ai-runs/{id}` and stop it with `DELETE /api/ai-runs/{id}`. `sourceSystem` / `sourceId` say where an imported document came from and its id there (both null for a document added in HealthLog); `REPORT_SCHEDULE` marks a doctor report the server filed on the owner's schedule (no `sourceUrl`); `GOOGLE_DRIVE` and `SERVER_FOLDER` mark a document the server read from the owner's Drive folder or a folder on the server (`sourceId` is a file key and checksum, nothing to look up; no `sourceUrl`); treat an unknown `sourceSystem` as OTHER when decoding. `sourceUrl` is the document's page in the Paperless-ngx or Papra archive the owner has connected (http or https), built by the server from that connection; it is filled on the list (`GET /api/documents/inbound`) and on the detail read and edit (`GET` / `PATCH /api/documents/inbound/{id}`), only for the owner acting on their own record and only while the connection, the id and the operator's origin list allow it; it is null for a delegate or a guardian and in every other response. Open it in a browser; never send credentials to it. Treat an unknown `kind` value as OTHER when decoding.",
  });

export const inboundDocumentDetail = inboundDocument
  .extend({
    facts: z.array(extractedFact),
    vaccinationLinks: z.array(vaccinationLink).nullable().meta({
      description:
        "Vaccination doses this document is filed against. Null when the caller acts inside somebody else's record under a grant that does not cover the health background the doses live in: the page is shared, the doses are not, and an empty list would claim the page records none.",
    }),
    summary: z.string().nullable(),
    summaryGeneratedAt: z.string().nullable(),
    summaryState: z.enum(DOCUMENT_SUMMARY_STATES),
    extractionIncomplete: z.boolean().meta({
      description:
        "Whether the staged facts may leave part of the document out: a part of a long document was cut at the provider's output limit or not read, the text or pages ran past what the reads take, or the document held more facts than one review takes. Kept from the last extraction (the extract route, its background run, or automatic lab staging) until the next one replaces the facts; false for a document never extracted. A review shows it whenever it is opened, not only when the run ends.",
    }),
    aiFailures: z.array(aiJobFailure).meta({
      description:
        "v1.49 — why the latest background AI work on this document stopped, one entry per kind (`documentSummary`, `documentIndex`, `documentRead`), newest first. Empty when nothing failed or the work succeeded since. Absent on servers older than v1.49.",
    }),
  })
  .meta({
    id: "InboundDocumentDetail",
    description:
      'A stored document plus its staged facts. `summary` is a short (3-4 sentence) plain-language description of WHAT the document is, generated once and then served from storage; it is descriptive only, never a diagnosis. `summaryGeneratedAt` is when it was generated (null until then). `summaryState` says what became of it, because a null `summary` on its own is ambiguous: NONE = never attempted (the `documentsAutoAiRead` opt-in was off at upload, reading documents with AI was closed for the record at upload, or the document predates it — no backfill reaches these), PENDING = a job is enqueued or running, READY = stored and returned in `summary`, WITHHELD = generated but blocked by the outbound safety screen and therefore never returned as text, UNAVAILABLE = attempted and could not produce one (no vision provider, spent budget, withdrawn consent, unreadable file, provider error). Only PENDING may be presented as "being generated"; WITHHELD and UNAVAILABLE are both re-attemptable via POST `/api/documents/inbound/{id}/summary`. Treat an unknown value as UNAVAILABLE when decoding.',
  });

const listResponse = z
  .object({
    documents: z.array(inboundDocument),
    nextCursor: z.string().nullable(),
  })
  .meta({
    id: "InboundDocumentList",
    description:
      "A page of documents plus an opaque `nextCursor` (the id to pass back as `cursor` for the next page; null when the list is exhausted).",
  });

const confirmResponse = z
  .object({
    approved: z.array(
      z.object({
        factId: z.string(),
        recordType: z.string(),
        recordId: z.string(),
      }),
    ),
    rejected: z.array(z.string()),
    needsReview: z.array(z.string()),
    failed: z.array(z.object({ factId: z.string(), reason: z.string() })),
  })
  .meta({
    id: "InboundConfirmResponse",
    description:
      "The outcome per decision: `approved` (committed, with the new record ref), `rejected` (discarded), `needsReview` (refused — edit first, fail-closed), `failed` (a per-fact commit miss, e.g. a numeric observation with no unit).",
  });

const kindValues = [...INBOUND_DOCUMENT_KINDS];

const documentUploadReceipt = z
  .object({
    id: z.string().nullable(),
    duplicate: z.boolean(),
    deleted: z.literal(true).optional(),
  })
  .meta({
    id: "DocumentUploadReceipt",
    description:
      "What an upload answers instead of the stored row. A narrow `documents:write` token always gets this shape (`duplicate: false` on 201, `true` on 200): a credential that can only add files learns whether a file is stored, not its title, filename or links. Every caller gets it when the upload's source key belongs to a document the owner DELETED (`deleted: true`, 200, nothing stored); `id` is the tombstoned row, or null once the 30-day purge removed it.",
  });

// Shared by the POST 200 (duplicate) and 201 (created) responses — the
// envelope id must be registered exactly once. The duplicate answer flags
// itself at the envelope level, beside the request id.
const documentUploadEnvelope = z
  .object({
    data: z.union([inboundDocument, documentUploadReceipt]),
    error: z.null(),
    meta: z
      .object({
        requestId: z.string().optional(),
        duplicate: z
          .literal(true)
          .optional()
          .describe(
            "Present on a 200: the bytes or the source key were already stored, and `data` is the existing row (or the receipt).",
          ),
        deleted: z
          .literal(true)
          .optional()
          .describe(
            "Present with `duplicate` when the source key belongs to a document the owner deleted. Nothing was stored.",
          ),
      })
      .optional(),
  })
  .meta({ id: "DocumentUploadEnvelope" });

/**
 * A `DOCUMENT_EXTRACT` run's result. Smaller than the synchronous extract
 * body: the facts are staged on the document and read from it.
 */
export const documentExtractRunResult = z
  .object({
    documentId: z.string(),
    factsStaged: z
      .number()
      .int()
      .describe(
        "How many facts were staged PENDING for review. Read them from `GET /api/documents/inbound/{id}`; the confirm route stays the only write into the record.",
      ),
    status: statusEnum,
    incomplete: z
      .literal(true)
      .optional()
      .describe(
        "Present when part of the document's facts may be missing from the staged ones: a long document is read a page or a part at a time, and a read stopped at the provider's output limit (its complete facts kept), a part could not be read or was not reached (the day's budget, the run's deadline, AI turned off meanwhile), or the document holds more facts than one review takes. The staged facts are still worth reviewing; the person should check them against the document.",
      ),
  })
  .meta({ id: "DocumentExtractRunResult" });

/** The suggest route's body; also a `DOCUMENT_SUGGEST` run's result. */
export const documentSuggestResponse = z
  .object({
    suggestions: z.object({
      title: z.string().nullable(),
      kind: kindEnum.nullable(),
      documentDate: z.string().nullable(),
    }),
  })
  .meta({ id: "DocumentSuggestResponse" });

/** The summary route's body; also a `DOCUMENT_SUMMARY` run's result. */
export const documentSummaryResponse = z
  .object({
    summary: z.string().optional(),
    text: z.string().optional(),
    persistence: z.enum(["stored", "withheld", "failed"]).optional(),
  })
  .meta({ id: "DocumentSummaryResponse" });

/** The index route's body; also a `DOCUMENT_INDEX` run's result. */
export const documentIndexResponse = z
  .object({
    documentId: z.string(),
    indexed: z.boolean(),
    tokenCount: z.number(),
    labFactsStaged: z
      .number()
      .describe(
        "How many lab facts the index run auto-staged for review (0 when the document is not a lab report, staging was not eligible, or facts already exist). Staged facts are PENDING — the confirm route remains the only write into Labs.",
      ),
  })
  .meta({ id: "DocumentIndexResponse" });

// ─── Recently deleted ──────────────────────────────────────────────────────

const deletedDocument = z
  .object({
    id: z.string(),
    kind: kindEnum,
    title: z.string().nullable(),
    filename: z.string().nullable(),
    mimeType: z.string(),
    byteSize: z.number().int(),
    documentDate: z
      .string()
      .nullable()
      .describe("User-set filing date (YYYY-MM-DD), or null."),
    sourceSystem: z
      .enum(DOCUMENT_SOURCE_SYSTEMS)
      .nullable()
      .describe(
        "The system an imported document came from, or null for one added in HealthLog.",
      ),
    deletedAt: isoDateTime(),
    purgeAt: isoDateTime().describe(
      "When the daily purge becomes due for this document: `deletedAt` plus `graceDays`. The purge runs once a day, so the document is removed at the first run after this instant.",
    ),
  })
  .meta({ id: "DeletedDocument" });

const deletedDocumentList = z
  .object({
    documents: z.array(deletedDocument),
    graceDays: z
      .number()
      .int()
      .describe("Days a deleted document stays restorable."),
  })
  .meta({ id: "DeletedDocumentList" });

const documentPurgeResult = z
  .object({ id: z.string(), purged: z.literal(true) })
  .meta({ id: "DocumentPurgeResult" });

export const inboundDocumentPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/documents/inbound": {
    get: {
      tags: ["Documents"],
      summary: "List stored documents",
      description:
        "The caller's stored documents with title/filename search, category filter, a `documentDate` range, sort, and keyset pagination. Owner-scoped; gated on the opt-in `inboundDocuments` module.",
      parameters: [
        {
          name: "q",
          in: "query",
          required: false,
          schema: { type: "string", maxLength: 100 },
          description: "Case-insensitive search over title + filename.",
        },
        {
          name: "kind",
          in: "query",
          required: false,
          style: "form",
          explode: true,
          schema: {
            type: "array",
            items: { type: "string", enum: kindValues },
          },
          description:
            "Category filter — OR inside the facet. Repeat the parameter (or send a comma-separated value).",
        },
        {
          name: "episodeId",
          in: "query",
          required: false,
          schema: { type: "string" },
          description:
            "Only documents linked to this illness/condition episode.",
        },
        {
          name: "encounterId",
          in: "query",
          required: false,
          schema: { type: "string" },
          description:
            "Only documents linked to this visit. The procedure filter sends a `linkedProcedures` id from the usage read; an id that is not one of the caller's visits matches nothing.",
        },
        {
          name: "year",
          in: "query",
          required: false,
          schema: { type: "integer", minimum: 1900, maximum: 9999 },
          description:
            "Only documents whose filing date falls in this calendar year (UTC). Takes precedence over from/to.",
        },
        {
          name: "from",
          in: "query",
          required: false,
          schema: { type: "string", format: "date" },
          description: "Inclusive lower bound on documentDate (YYYY-MM-DD).",
        },
        {
          name: "to",
          in: "query",
          required: false,
          schema: { type: "string", format: "date" },
          description: "Inclusive upper bound on documentDate (YYYY-MM-DD).",
        },
        {
          name: "sort",
          in: "query",
          required: false,
          schema: {
            type: "string",
            enum: ["documentDate", "createdAt", "title"],
            default: "documentDate",
          },
        },
        {
          name: "order",
          in: "query",
          required: false,
          schema: { type: "string", enum: ["asc", "desc"], default: "desc" },
        },
        {
          name: "cursor",
          in: "query",
          required: false,
          schema: { type: "string" },
          description: "Keyset cursor (the `nextCursor` from a prior page).",
        },
        {
          name: "limit",
          in: "query",
          required: false,
          schema: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            default: 50,
          },
        },
      ],
      responses: {
        ...recordRefusal(),
        "200": {
          description: "A page of documents.",
          content: {
            "application/json": {
              schema: dataEnvelope(listResponse, "InboundDocumentListEnvelope"),
            },
          },
        },
        ...stdResponses,
      },
    },
    post: {
      parameters: [
        idempotencyKeyParameter,
        {
          name: "sourceSystem",
          in: "query",
          required: false,
          schema: { type: "string", enum: [...DOCUMENT_UPLOAD_SOURCE_SYSTEMS] },
          description:
            "Import source key, first half. Sent here (and, if also in the form, agreeing with it), a key the vault already holds is answered at once: the file is not stored or processed and the request does not count toward the hourly upload limit, only toward the lookup allowance shared with `GET /api/documents/inbound/source`.",
        },
        {
          name: "sourceId",
          in: "query",
          required: false,
          schema: { type: "string", maxLength: DOCUMENT_SOURCE_ID_MAX },
          description:
            "Import source key, second half. Both halves or neither; half a key is 422.",
        },
        {
          name: "sourceInstance",
          in: "query",
          required: false,
          schema: { type: "string", maxLength: DOCUMENT_SOURCE_INSTANCE_MAX },
          description:
            "Optional, with a key. The instance of `sourceSystem` the id belongs to, as its http(s) address; normalised to the origin (`scheme://host[:port]`). The same id in two instances is two documents. Optional: a key stored without an instance (every upload before v1.39.3) matches any instance of its system, and a key sent without one matches any stored instance. If also sent in the form it must agree.",
        },
      ],
      tags: ["Documents"],
      summary: "Store a document (no extraction)",
      description:
        'STORE-ONLY upload. Stores the raw document ENCRYPTED at rest with `status: STORED` and runs NO extraction — provider-free, no AI consent / budget / egress. A file is always filable, even with no document-scan provider configured. `multipart/form-data`: a `file` plus optional `title`, `kind`, `documentDate` (YYYY-MM-DD), and repeated `episodeIds` form fields (pre-link to the caller\'s illness/condition episodes). Accepted types (magic-byte sniffed, never the wire Content-Type): PDF/JPEG/PNG/WebP/GIF render inline; Office (docx/xlsx/pptx/doc/xls/ppt), text/CSV/Markdown/RTF, TIFF, HEIC/HEIF, XML/JSON are stored verbatim and served download-only. HEIC is stored as-is but attachment-only — prefer transcoding to JPEG client-side for inline preview parity. Error contract: `413` with `meta.reason = "fileTooLarge"` (+ `maxFileBytes`) or `"quotaExceeded"` (+ `quotaBytes`, `usedBytes`); `415` with `meta.reason = "unsupportedType"`. A same-user duplicate (same bytes) returns 200 + `meta.duplicate: true` with the existing row — not an error. `Idempotency-Key` honoured. Read `GET /api/documents/inbound/usage` for the effective limits before offering an upload. AI extraction is a separate opt-in action — see `POST /api/documents/inbound/{id}/extract`.\n\n' +
        "**Importing from another system (v1.39.2).** Optional `sourceSystem` (`PAPERLESS`, `PAPRA`, `OTHER`) and `sourceId` (its id there, printable, up to 128 characters, never `.` or `..`; needs `sourceSystem`) key the upload, optionally with `sourceInstance` (v1.39.3: the address of the Paperless-ngx or Papra it came from, normalised to its origin; without it the key matches any instance of the system). A re-send with a known key is a duplicate: 200 with the live row (`meta.duplicate: true`), or, when the owner DELETED that document, 200 with `data.deleted: true` and `meta.deleted: true` and nothing stored; this holds after the 30-day purge too. The key may also ride the query string (`?sourceSystem=…&sourceId=…`): a key the vault already holds is then answered at once, the file is not stored or processed, and the request counts only toward the lookup allowance shared with `GET /api/documents/inbound/source` (5000 an hour per token, per person for a session; 429 past it), not toward the hourly upload limit. A key in both places must agree (else 422). Every other upload counts toward the hourly upload limit, duplicates included. A key that is answered with an existing document by its bytes is remembered for that document, so deleting it keeps that key deleted too; one document takes at most 20 such keys, beyond which the upload is refused 409 (`documents.inbound.sourceAliasLimit`). `OTHER` is one shared namespace per account: two different systems both sent as `OTHER` must not reuse each other\'s ids. `aiRead=defer` holds back automatic AI reading for this upload: the thumbnail and a local text index still run, the summary and lab staging do not, and the document stays out of every automatic AI path (the summary catch-up, the automatic index, Index all for search) until the person reads it with AI or generates its summary. Absent, behaviour is unchanged.\n\n" +
        "**Narrow token.** Also reachable with a `documents:write` Bearer (minted at `POST /api/tokens/documents`), which reaches only this route and the source-key lookup `GET /api/documents/inbound/source`. Such a caller draws on a bucket of its own, keyed on the token (default 120 an hour, `DOCUMENT_UPLOAD_LIMIT_PER_HOUR`, clamped 1-1000; the 429 carries `Retry-After` and `X-RateLimit-*`), and gets a `DocumentUploadReceipt` instead of the stored row; its 413 `quotaExceeded` carries no `quotaBytes` / `usedBytes`. The response is an untagged union (row or receipt) on purpose: a discriminator would need a new field on the row every existing client decodes. A cookie or wildcard caller keeps the 60-an-hour per-user bucket and the full row. With the vault module off the answer is 403 `module.disabled` for every caller.\n\n" +
        `**Inside a managed profile.** ${GUARDIAN_VAULT_NOTE} The file counts against the record's quota and limits, and automatic AI reading follows the record's own settings and consent. The hourly upload allowance and the concurrent-upload slot are the uploader's. A \`documents:write\` token never acts on another record.`,
      requestBody: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: z.object({
              file: z.string().meta({
                format: "binary",
                description:
                  "The document. Validated by magic-byte MIME sniff, not the wire Content-Type.",
              }),
              title: z
                .string()
                .optional()
                .meta({ description: "Optional user label." }),
              kind: kindEnum
                .optional()
                .meta({ description: "Optional category." }),
              documentDate: z.string().optional().meta({
                description:
                  "Optional user filing date (YYYY-MM-DD). Defaults to the upload day when omitted so the library sort/filter/display stay aligned.",
              }),
              episodeIds: z.array(z.string()).optional().meta({
                description:
                  "Optional condition pre-links (repeat the field per id). Every id must be a live episode of the caller.",
              }),
              encounterIds: z.array(z.string()).optional().meta({
                description:
                  "Optional visit pre-links (repeat the field per id). Every id must be a live visit of the caller; an unknown one refuses the upload rather than dropping the link the person asked for.",
              }),
              sourceSystem: z
                .enum(DOCUMENT_UPLOAD_SOURCE_SYSTEMS)
                .optional()
                .meta({
                  description:
                    "Optional. The system an imported document comes from. Shown on the detail view.",
                }),
              sourceId: z.string().max(DOCUMENT_SOURCE_ID_MAX).optional().meta({
                description:
                  "Optional. The document's id in `sourceSystem`; requires it. Unique per account across live and deleted documents.",
              }),
              sourceInstance: z
                .string()
                .max(DOCUMENT_SOURCE_INSTANCE_MAX)
                .optional()
                .meta({
                  description:
                    "Optional; requires `sourceId`. The instance of `sourceSystem` the id belongs to, as its http(s) address; normalised to the origin (`scheme://host[:port]`). The same id in two instances is two documents. Optional: a key stored without an instance (every upload before v1.39.3) matches any instance of its system, and a key sent without one matches any stored instance.",
                }),
              aiRead: z.enum(["defer"]).optional().meta({
                description:
                  "Optional. `defer` holds back automatic AI reading for this upload (local index and thumbnail only).",
              }),
            }),
          },
        },
      },
      responses: {
        ...recordRefusal(),
        ...idempotentWrite(),
        "200": {
          description:
            "Duplicate — the same bytes, or the same source key, are already stored: the existing row (a `DocumentUploadReceipt` for a `documents:write` token), with `meta.duplicate: true` at the envelope level. When the source key belongs to a document the owner deleted: a receipt with `deleted: true` and `meta.deleted: true`, nothing stored.",
          content: {
            "application/json": {
              schema: documentUploadEnvelope,
            },
          },
        },
        "201": {
          description:
            "The stored document (a `DocumentUploadReceipt` for a `documents:write` token).",
          content: {
            "application/json": {
              schema: documentUploadEnvelope,
            },
          },
        },
        "413": {
          description:
            "Too large: `meta.reason` is `fileTooLarge` (with `maxFileBytes`) or `quotaExceeded` (with `quotaBytes` + `usedBytes`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The same bytes are already stored under 20 other import source ids (`documents.inbound.sourceAliasLimit`). Nothing was stored or remembered.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description:
            'Unsupported or unidentifiable type (`meta.reason = "unsupportedType"`). Executables, HTML/SVG, and generic archives are always refused.',
          content: { "application/json": { schema: errorEnvelope } },
        },
        "404": {
          description:
            "An `episodeIds` or `encounterIds` id is not a live episode or visit of the caller (`documents.inbound.episodeNotFound` / `documents.inbound.encounterNotFound`). Nothing was stored.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "408": {
          description:
            "The upload stopped arriving. `meta.errorCode` = `documents.inbound.uploadTimeout`. Nothing was stored; send it again.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "400": {
          description:
            "The multipart body or the file in it could not be read. Nothing was stored.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/documents/inbound/source": {
    get: {
      tags: ["Documents"],
      summary: "Look up an import source key",
      description:
        "Whether the vault already holds a document under this import source key, so an importer can skip a document before downloading it from the source system. Answers exactly what an upload with the same key would: `known`, the document `id` (null once a deleted document was purged), and whether the owner `deleted` it. Checks the document's own key, keys remembered for it when an import sent the same bytes under another key, and the keys of purged documents. Reachable with a `documents:write` Bearer (the scope's second and last route) or a cookie session; stores nothing. 5000 lookups an hour per token (per person for a session), shared with the upload's query-string key check; gated on the `inboundDocuments` module.",
      parameters: [
        {
          name: "sourceSystem",
          in: "query",
          required: true,
          schema: { type: "string", enum: [...DOCUMENT_UPLOAD_SOURCE_SYSTEMS] },
        },
        {
          name: "sourceId",
          in: "query",
          required: true,
          schema: { type: "string", maxLength: DOCUMENT_SOURCE_ID_MAX },
        },
        {
          name: "sourceInstance",
          in: "query",
          required: false,
          schema: { type: "string", maxLength: DOCUMENT_SOURCE_INSTANCE_MAX },
          description:
            "The instance of `sourceSystem` the id belongs to, as its http(s) address; normalised to the origin (`scheme://host[:port]`). The same id in two instances is two documents. Optional: a key stored without an instance (every upload before v1.39.3) matches any instance of its system, and a key sent without one matches any stored instance.",
        },
      ],
      responses: {
        "200": {
          description: "The answer for this key.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z
                  .object({
                    known: z.boolean(),
                    id: z.string().nullable(),
                    deleted: z.boolean(),
                  })
                  .meta({ id: "DocumentSourceLookup" }),
                "DocumentSourceLookupEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/documents/inbound/capability": {
    get: {
      tags: ["Documents"],
      summary: "Probe document-AI availability + egress",
      description:
        'Cheap probe (no provider call) the vault uses to decide the AI transport and whether to warn before a read leaves the machine. Resolved over the DOCUMENT provider order (local-first, ChatGPT-subscription OAuth last), so `mode` / `pdfSupported` / `egress` match exactly what the document AI routes do. `egress` is vendor-blind: `"local"` (a self-hosted model — the document never leaves the operator\'s machine) or `"external"` (a third-party AI service). The vault shows a per-egress notice before any external document read; sending a document to any external provider also requires an active `ai_extraction` or `ai_full` consent receipt. `ai` is the `documentAi` capability for the record: when the operator turned reading documents off, the module is off, or the record is somebody else\'s, `available` is false with a null `reason` and `ai.reason` says why. A missing consent receipt leaves the read offered (`ai.reason = "consent_required"`), because the read is where the person is asked for it.',
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Document-AI capability flags + egress class.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z
                  .object({
                    available: z.boolean(),
                    mode: z.enum(["vision", "text"]).nullable(),
                    reason: z
                      .enum(["no-provider", "enable-local-ocr"])
                      .nullable(),
                    pdfSupported: z.boolean(),
                    egress: z.enum(["local", "external"]).nullable(),
                    ai: aiCapabilityState,
                  })
                  .meta({ id: "DocumentAiCapability" }),
                "DocumentAiCapabilityEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/documents/inbound/usage": {
    get: {
      tags: ["Documents"],
      summary: "Storage usage + effective limits",
      description:
        "The caller's vault usage and effective limits: `usedBytes` (every non-purged row — tombstones inside the 30-day undo grace still count), `quotaBytes` (per-user override ?? instance default), `maxFileBytes` (admin-tunable per-file cap), `acceptedExtensions` for picker `accept` lists, `linkedEpisodes` (episodes carrying at least one live document link — the condition-filter chips), and `linkedProcedures` (visits of kind PROCEDURE carrying at least one live document link, newest first — the procedure-filter choices; pass one's `encounterId` to the list's `encounterId` filter). `linkedProcedures` is empty when a sharing grant does not cover the visits section. Read this before offering an upload.",
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Usage + limits.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z
                  .object({
                    usedBytes: z.number(),
                    quotaBytes: z.number(),
                    maxFileBytes: z.number(),
                    acceptedExtensions: z.array(z.string()),
                    linkedEpisodes: z.array(
                      z.object({
                        episodeId: z.string(),
                        name: z.string(),
                      }),
                    ),
                    linkedProcedures: z.array(
                      z.object({
                        encounterId: z.string(),
                        occurredAt: isoDateTime(),
                        reason: z.string().nullable(),
                        bodySite: z.string().nullable(),
                        laterality: z
                          .enum(["LEFT", "RIGHT", "BOTH"])
                          .nullable(),
                        practitionerName: z.string().nullable(),
                      }),
                    ),
                    assistAvailable: z
                      .boolean()
                      .describe(
                        "Whether a document read can run for this record now: a provider can serve it and the `documentAi` capability is not closed by the operator, the module or the sharing grant. The same answer as `available` on GET /api/documents/inbound/capability.",
                      ),
                    contentIndex: z.object({
                      enabled: z.boolean(),
                      indexedCount: z.number(),
                      totalCount: z.number(),
                    }),
                    deletedCount: z
                      .number()
                      .int()
                      .describe(
                        "How many of the caller's documents are deleted and not yet purged (Recently deleted, `GET /api/documents/inbound/deleted`). Always 0 while acting inside somebody else's record, where Recently deleted is not offered.",
                      ),
                    labResultCount: z
                      .number()
                      .int()
                      .describe(
                        "How many live documents are filed as lab results. The lab pages link to them only when this is above zero.",
                      ),
                  })
                  .meta({ id: "DocumentUsage" }),
                "DocumentUsageEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/documents/inbound/layout": {
    get: {
      tags: ["Documents"],
      summary: "Get the vault presentation",
      description:
        "The resolved card/list view and month arrangement for the vault, with defaults filled in when nothing has been chosen. Inside a shared record this answers the owner's choice.",
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The resolved presentation.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                documentsLayoutSchema,
                "DocumentsLayoutEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    put: {
      tags: ["Documents"],
      summary: "Change the vault presentation",
      description:
        "Preserve-when-absent: a body carrying only `view` keeps the stored arrangement and vice versa. Returns the full resolved presentation. Refused while acting inside somebody else's record.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: documentsLayoutPutBody } },
      },
      responses: {
        "200": {
          description: "The presentation as stored.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                documentsLayoutSchema,
                "DocumentsLayoutSavedEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/documents/inbound/bulk": {
    post: {
      tags: ["Documents"],
      summary: "Bulk action over documents",
      description:
        "Applies one action to up to 100 of the record's documents and returns a per-id result array — a partial failure never aborts the batch. `error` is `notFound` (unknown / foreign / tombstoned where liveness is required) or `conflict` (restore blocked by a live duplicate of the same bytes). " +
        GUARDIAN_VAULT_NOTE,
      requestBody: {
        required: true,
        content: { "application/json": { schema: documentBulkRequest } },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Per-id outcomes.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z
                  .object({
                    results: z.array(
                      z.object({
                        id: z.string(),
                        ok: z.boolean(),
                        error: z.string().nullable(),
                      }),
                    ),
                  })
                  .meta({ id: "DocumentBulkResponse" }),
                "DocumentBulkEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
        ...notFoundResponse(
          "A condition episode or visit the body links",
          "documents.inbound.episodeNotFound",
          "documents.inbound.encounterNotFound",
        ),
      },
    },
  },
  "/api/documents/inbound/{id}": {
    get: {
      tags: ["Documents"],
      summary: "Get a document + its staged facts",
      description:
        "The document plus every staged fact for the review screen. Owner-scoped.",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Document detail.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.intersection(
                  withRelated(inboundDocumentDetail),
                  z.object({
                    imagingLinks: z.array(imagingLink).nullable().meta({
                      description:
                        "v1.51 — the imaging exams this document belongs to, oldest exam first. Null under a grant that does not cover the labs section the exams live in. Present on this read only; absent on servers older than v1.51.",
                    }),
                  }),
                ),
                "InboundDocumentDetailEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
        ...notFoundResponse("Document", "documents.inbound.notFound"),
      },
    },
    patch: {
      tags: ["Documents"],
      summary: "Edit a document's metadata",
      description:
        "Rename / recategorise / set the user filing date on a stored document, or replace its episode, visit and vaccination links. No mass assignment. Returns the updated document + its staged facts. " +
        GUARDIAN_VAULT_NOTE,
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      requestBody: {
        required: true,
        content: { "application/json": { schema: documentUpdateRequest } },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The updated document.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                inboundDocumentDetail,
                "InboundDocumentUpdateEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
        ...notFoundResponse(
          "The document, or a condition episode, visit or vaccination the body links",
          "documents.inbound.notFound",
          "documents.inbound.episodeNotFound",
          "documents.inbound.encounterNotFound",
          "documents.inbound.vaccinationNotFound",
        ),
      },
    },
    delete: {
      tags: ["Documents"],
      summary: "Discard a document",
      description:
        "Soft-deletes the document + its staging. Facts already approved into the structured stores are independent rows and are NOT affected. " +
        GUARDIAN_VAULT_NOTE,
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Discarded.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ id: z.string(), discarded: z.boolean() }),
                "InboundDiscardEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
        ...notFoundResponse("Document", "documents.inbound.notFound"),
      },
    },
  },
  "/api/documents/inbound/{id}/restore": {
    post: {
      tags: ["Documents"],
      summary: "Restore a discarded document",
      description:
        'Clears the soft-delete tombstone within the 30-day undo grace, and forgets any import-ledger entry for the document\'s source keys. 409 when the tombstone is already purged (the undo window is over, or the document was deleted for good) or when an identical live document blocks the restore (`meta.reason = "duplicateExists"`). Restoring an already-live document is a no-op success. ' +
        GUARDIAN_VAULT_NOTE,
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The restored document + its staged facts.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                inboundDocumentDetail,
                "InboundRestoreEnvelope",
              ),
            },
          },
        },
        "409": {
          description:
            "Not restorable: purged past the grace window, or an identical live document exists.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/documents/inbound/deleted": {
    get: {
      tags: ["Documents"],
      summary: "List Recently deleted",
      description:
        "The caller's deleted documents that the purge has not removed yet, newest deletion first, metadata only. Each carries `purgeAt`, when the daily purge becomes due for it. Restore one with `POST /api/documents/inbound/{id}/restore` (or the bulk `restore` action); remove one for good ahead of time with `POST /api/documents/inbound/{id}/purge`. Capped at 200 rows (`meta.truncated`, `meta.limit`). " +
        GUARDIAN_VAULT_NOTE +
        " Deleting for good stays with the owner.",
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Recently deleted.",
          content: {
            "application/json": {
              schema: listEnvelope(
                deletedDocumentList,
                "DeletedDocumentListEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/documents/inbound/{id}/purge": {
    post: {
      tags: ["Documents"],
      summary: "Delete a deleted document for good",
      description:
        "Removes one deleted document now instead of when the grace window ends, through the same purge the daily job runs: the row and everything that cascades from it go, and an imported document's source keys are kept in the import ledger, so an importer re-sending it is still answered as deleted. Only a deleted document can be purged: a live one answers 409 `documents.inbound.notDeleted`. 404 `documents.inbound.notFound` when the caller has no such document. Owner-only, a managed profile's guardian included: inside somebody else's record it is refused, and the daily purge removes the document when its grace window ends.",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      responses: {
        "200": {
          description: "Removed for good.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                documentPurgeResult,
                "DocumentPurgeResultEnvelope",
              ),
            },
          },
        },
        "409": {
          description: "The document is not deleted.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        ...notFoundResponse("Document", "documents.inbound.notFound"),
      },
    },
  },
  "/api/documents/inbound/{id}/original": {
    get: {
      tags: ["Documents"],
      summary: "View / download the original document",
      description:
        "Decrypts and serves the raw uploaded document (the bytes stored encrypted at rest under `InboundDocument.contentEncrypted`). Owner-scoped + gated on the opt-in `inboundDocuments` module. Serving posture follows the document's `servingClass`: inline types (PDF/JPEG/PNG/WebP/GIF) come with their true Content-Type, `Content-Disposition: inline`, `nosniff`, and a `Content-Security-Policy: sandbox` header; attachment types (Office/text/TIFF/HEIC/XML/JSON) ALWAYS come as `application/octet-stream` + `Content-Disposition: attachment` + `nosniff` — never inline. A non-ASCII filename is carried via RFC 5987 `filename*`. Fails closed (500) on a decrypt error — it never returns the ciphertext.",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      responses: {
        ...recordRefusal(),
        "200": {
          description:
            "The decrypted original document bytes. Inline types carry the stored MIME type; attachment types are served as application/octet-stream.",
          content: {
            "application/pdf": {
              schema: { type: "string", format: "binary" },
            },
            "image/*": {
              schema: { type: "string", format: "binary" },
            },
            "application/octet-stream": {
              schema: { type: "string", format: "binary" },
            },
          },
        },
        ...stdResponses,
        "500": {
          description:
            "The stored document could not be decrypted. `meta.errorCode` = `documents.inbound.decryptFailed`. The ciphertext is never served.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...notFoundResponse("Document", "documents.inbound.notFound"),
      },
    },
  },
  "/api/documents/inbound/{id}/thumbnail": {
    get: {
      tags: ["Documents"],
      summary: "View the document preview thumbnail",
      description:
        "Decrypts and serves the document's small JPEG preview thumbnail (~320px long edge), rendered in the background from the original and stored encrypted at rest under `DocumentThumbnail.thumbnailEncrypted`. Owner-scoped + gated on the opt-in `inboundDocuments` module. Always `Content-Type: image/jpeg` + `nosniff` + `Cache-Control: private, no-store`; loaded as an `<img>` subresource. 404 when no thumbnail exists yet (freshly uploaded / still rendering / unsupported type) — the caller shows a placeholder. Fails closed (500) on a decrypt error — it never returns the ciphertext.",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The decrypted JPEG preview thumbnail bytes.",
          content: {
            "image/jpeg": {
              schema: { type: "string", format: "binary" },
            },
          },
        },
        ...stdResponses,
        "500": {
          description:
            "The stored thumbnail could not be decrypted. `meta.errorCode` = `documents.inbound.decryptFailed`. The ciphertext is never served.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...notFoundResponse(
          "The document or its thumbnail",
          "documents.inbound.notFound",
        ),
      },
    },
  },
  "/api/documents/inbound/{id}/extract": {
    post: {
      tags: ["Documents"],
      summary: "Extract facts from a stored document",
      description:
        "Optional AI enhancement on an already-stored document. Runs the dedicated OCR/vision provider over the stored original and stages STRUCTURED FACTS for review. Answers under the `documentAi` capability (403 with the capability envelope when it is closed), then rate / budget gated. With no provider configured this returns 422 (`documents.inbound.providerUnsupported`, with `meta.capability` and `meta.reason = \"no_provider\"`) — the stored document is untouched, only the enhancement fails. Three modes: VISION (empty body) decrypts and scans the stored original (a PDF is rendered and read a page at a time; one that will not render answers 422 `documents.inbound.extractFailed`; on a server that cannot render PDF pages at all, a provider that reads PDFs natively gets the PDF whole, any other provider reads its text layer a page group at a time with the pages without one reported through `extractionIncomplete`, and a scanned PDF with no text layer answers 422 `documents.inbound.pdfRendererUnavailable`); TEXT (`application/json`, opt-in local OCR) `{ mode: \"text\", text }` structures browser-OCR'd text; STORED (`application/json`) `{ mode: \"stored\" }` structures the document's own stored extracted text (its content index) — the manual recovery for a skipped/failed automatic staging run, 422 `documents.inbound.notIndexed` when no stored text exists. A long document is read a page or a part at a time under the same per-read limits as the lab scan (`LABS_OCR_EXTRACT`), each read after the first reserved against the day's budget on its own. Without `Prefer: respond-async` the extraction runs inside the request and makes at most three reads (six model calls): a longer document has its pages or text shared out between them, and what does not fit is left out and reported as `extractionIncomplete: true` on the answered document; the background run reads it a page at a time within its own deadline; an extraction in which no read produced a complete fact fails with 422 `documents.inbound.outputLimit` when the reads stopped at the provider's output limit, 429 `documents.inbound.budgetExceeded` when the budget refused the reads, and 422 `documents.inbound.extractFailed` only when the provider's answers were not the schema. Extraction reproduces what the document states — it never interprets. Nothing reaches the structured stores here; the confirm route is the only write path. With `Prefer: respond-async` (v1.40) the extraction runs in the background: after the same quick refusals the route answers 202 with a run id, a second request while an extraction of this document from the same input is queued or running answers with that run, and `GET /api/ai-runs/{id}` serves `DocumentExtractRunResult` (`{ documentId, factsStaged, status }`, plus `incomplete` when part of the document may be missing from the staged facts; not the document detail) as the run's `result`. Staging re-checks the document under a row lock, so a review finished while the read ran fails the run with `documents.inbound.alreadyPartlyConfirmed` (409) or `documents.inbound.alreadyConfirmed` (422) and leaves the review untouched; the synchronous form answers the same in that race.",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
        preferRespondAsyncParameter,
      ],
      requestBody: {
        required: false,
        content: {
          "application/json": {
            schema: z
              .union([
                z.object({
                  mode: z.literal("text"),
                  text: z.string(),
                  kind: kindEnum.optional(),
                }),
                z.object({
                  mode: z.literal("stored"),
                }),
              ])
              .meta({ id: "InboundExtractRequest" }),
          },
        },
      },
      responses: {
        "200": {
          description: "The document with its newly staged facts.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                inboundDocumentDetail,
                "InboundExtractEnvelope",
              ),
            },
          },
        },
        "409": {
          description:
            "Re-extraction refused: at least one fact on this document is already APPROVED. `meta.errorCode` = `documents.inbound.alreadyPartlyConfirmed`. Re-extracting would sever committed-record provenance and duplicate committed records, so the user must finish reviewing or discard the document first.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...aiRunAccepted,
        ...documentReadFailed,
        "500": {
          description:
            "The read could not be started. `meta.errorCode` = `aiRuns.failed`. Nothing was staged.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...documentAiRefusals,
        ...stdResponses,
        ...notFoundResponse("Document", "documents.inbound.notFound"),
      },
    },
  },
  "/api/documents/inbound/{id}/lab-values": {
    post: {
      tags: ["Documents"],
      summary: "Read a stored lab report's values without AI",
      description:
        "Reads the lab values of an already-stored document by rule, with no model, and stages them as OBSERVATION facts PENDING for the same review the AI extraction fills (`providerType` on the document becomes `local-parser`). It reads the document's stored text: the PDF text layer, or what OCR on this server read off a scanned PDF or a photo when the document was indexed. One reading per table row (name, value, printed flag dropped, unit, printed range, the range also before the unit); a row counts when its name is a marker the app knows, or when it has a recognised unit and a range that reduces to bounds. Nothing is interpreted: no code is set unless printed, no value is compared to its range, no unit converted. A row the reader is unsure about (an OCR unit repaired, a number that reads two ways, no unit) arrives with `needsReview`. No AI capability is asked for: the route answers with AI turned off and with no provider configured. Requires the documents and labs modules. Replaces earlier staged facts; refused once any fact is APPROVED (409 `documents.inbound.alreadyPartlyConfirmed`) or the document is CONFIRMED (422 `documents.inbound.alreadyConfirmed`), re-checked under a row lock. 422 `documents.inbound.notIndexed` when the document has no stored text yet. 30 requests a minute per account (429 `documents.inbound.rateLimited`). Nothing reaches the structured stores here; the confirm route is the only write path.",
      parameters: [
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      responses: {
        "200": {
          description: "The document with its newly staged facts.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                inboundDocumentDetail,
                "InboundLabValuesEnvelope",
              ),
              examples: {
                scannedLabReport: {
                  summary:
                    "A scanned report read by OCR: two rows matched a marker, one with a repaired OCR unit waits for review",
                  value: inboundLabValuesExample,
                },
              },
            },
          },
        },
        "409": {
          description:
            "Refused: at least one fact on this document is already APPROVED. `meta.errorCode` = `documents.inbound.alreadyPartlyConfirmed`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        ...recordRefusal(MODULE_DISABLED_DESCRIPTION),
        "422": {
          description:
            "The document is confirmed (`documents.inbound.alreadyConfirmed`) or has no stored text yet (`documents.inbound.notIndexed`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...notFoundResponse("Document", "documents.inbound.notFound"),
      },
    },
  },
  "/api/documents/inbound/{id}/suggest": {
    post: {
      tags: ["Documents"],
      summary: "Suggest filing metadata (drafts only)",
      description:
        "Optional AI assist on an already-stored document. Runs ONE provider call over the stored original (VISION, empty body) or browser-OCR'd text (TEXT, `application/json` `{ mode: \"text\", text }`, opt-in local OCR) and returns a `{ title, kind, documentDate }` DRAFT for the edit form. Answers under the `documentAi` capability (403 with the capability envelope when it is closed), then rate / budget gated (shares the per-user document-AI bucket with extract/summary/index — default 6/hour, operator-tunable via `DOCUMENT_AI_LIMIT_PER_HOUR`; a slot is only consumed when the request reaches the provider, and the 429 carries `Retry-After`, the `X-RateLimit-Limit` / `-Remaining` / `-Reset` triple, and `meta.retryAt`). WRITES NOTHING — never stages facts, never flips status; the user reviews and saves. 422 (`documents.inbound.providerUnsupported`) with no provider configured. Never interprets or diagnoses; the title is a neutral filing label. With `Prefer: respond-async` (v1.40) the read runs in the background: after the same quick refusals the route answers 202 with a run id, a second request while a suggestion read of this document over the same transport is queued or running answers with that run, and `GET /api/ai-runs/{id}` serves this body as the run's `result`.",
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "string" } },
        preferRespondAsyncParameter,
      ],
      requestBody: {
        required: false,
        content: {
          "application/json": {
            schema: z.object({
              mode: z.literal("text"),
              text: z.string(),
              kind: kindEnum.optional(),
            }),
          },
        },
      },
      responses: {
        "200": {
          description: "The filing-metadata suggestion (drafts).",
          content: {
            "application/json": {
              schema: dataEnvelope(
                documentSuggestResponse,
                "DocumentSuggestEnvelope",
              ),
            },
          },
        },
        ...aiRunAccepted,
        ...documentReadFailed,
        ...documentAiRefusals,
        ...stdResponses,
        ...notFoundResponse("Document", "documents.inbound.notFound"),
      },
    },
  },
  "/api/documents/inbound/{id}/summary": {
    post: {
      tags: ["Documents"],
      summary: "Summarise or transcribe a document",
      description:
        "On-demand description of a stored document. `?mode=summary` (default) returns a short plain-language summary of WHAT the document is; it remains transient unless `persist=true` fills the empty stored-summary slot, while `persist=true&replace=true` explicitly replaces an existing summary. `?mode=text` returns transient raw transcribed text. Neither result reaches coach memory, snapshots, structured stores, or the search index. The summary is descriptive only and never a diagnosis. Same VISION (empty body) / TEXT (`application/json` `{ mode: \"text\", text }`, opt-in local OCR) dispatch as extract. Answers under the `documentAi` capability (403 with the capability envelope when it is closed), then rate / budget gated. 422 `documents.inbound.providerUnsupported` with no provider. With `Prefer: respond-async` (v1.40) the read runs in the background: after the same quick refusals the route answers 202 with a run id, and `GET /api/ai-runs/{id}` serves this body as the run's `result`. A second request while a read with the same `mode`, `persist` and `replace` is queued or running answers with that run. With `persist=true` the document's `summaryState` is PENDING while the run is queued or running (unless a summary is already stored) and becomes UNAVAILABLE when the run fails. `mode=text` over posted text calls no model and is answered synchronously either way (no `Preference-Applied`).",
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "string" } },
        {
          name: "mode",
          in: "query",
          required: false,
          schema: {
            type: "string",
            enum: ["summary", "text"],
            default: "summary",
          },
          description:
            "`summary` (plain-language description) or `text` (raw).",
        },
        {
          name: "persist",
          in: "query",
          required: false,
          schema: { type: "boolean", default: false },
          description:
            "For summary mode only: persist into an empty stored-summary slot.",
        },
        {
          name: "replace",
          in: "query",
          required: false,
          schema: { type: "boolean", default: false },
          description:
            "With `persist=true`, explicitly replace an existing stored summary.",
        },
        preferRespondAsyncParameter,
      ],
      requestBody: {
        required: false,
        content: {
          "application/json": {
            schema: z.object({
              mode: z.literal("text"),
              text: z.string(),
              kind: kindEnum.optional(),
            }),
          },
        },
      },
      responses: {
        "200": {
          description:
            "The summary and its persistence outcome, or transient extracted text.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                documentSummaryResponse,
                "DocumentSummaryEnvelope",
              ),
            },
          },
        },
        ...aiRunAccepted,
        ...documentReadFailed,
        ...documentAiRefusals,
        ...stdResponses,
        ...notFoundResponse("Document", "documents.inbound.notFound"),
      },
    },
  },
  "/api/documents/inbound/{id}/index": {
    post: {
      tags: ["Documents"],
      summary: "Build / refresh the content-search index",
      description:
        "Populates or refreshes one document's content-search index so search matches INSIDE its body. VISION (empty body) decrypts the stored original and runs one provider transcription (answers under the `documentAi` capability — 403 with the capability envelope when it is closed, including a missing `ai_extraction` / `ai_full` receipt for a provider that leaves the machine — then rate / budget gated); TEXT (`application/json` `{ mode: \"text\", text }`, opt-in local OCR) indexes browser-OCR'd text with no provider egress and stays available with AI off, so search keeps working. Persists ONLY AES-256-GCM ciphertext of the text plus opaque HMAC token hashes — no plaintext body, no plaintext token. Idempotent; re-indexing overwrites in place. A successful index continues into the same lab auto-staging the background worker performs (still-STORED lab-looking document with no facts, both modules on, provider + consent eligible); `labFactsStaged` reports how many facts were staged PENDING for review — confirmation stays the only write into Labs. Without `Prefer: respond-async` that staging runs inside the request and makes at most three reads (six model calls), like the extract route: what does not fit is left out and reported as `extractionIncomplete: true` on the document. With `Prefer: respond-async` (v1.40) the read runs in the background: after the same quick refusals the route answers 202 with a run id, a second request while a read of this document is queued or running answers with that run, and `GET /api/ai-runs/{id}` serves this body as the run's `result`. Text mode honours the preference too, because the lab staging it continues into is model work.",
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "string" } },
        preferRespondAsyncParameter,
      ],
      requestBody: {
        required: false,
        content: {
          "application/json": {
            schema: z.object({
              mode: z.literal("text"),
              text: z.string(),
              kind: kindEnum.optional(),
            }),
          },
        },
      },
      responses: {
        "200": {
          description: "The document was indexed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                documentIndexResponse,
                "DocumentIndexEnvelope",
              ),
            },
          },
        },
        ...aiRunAccepted,
        ...documentReadFailed,
        ...documentAiRefusals,
        ...stdResponses,
        ...notFoundResponse("Document", "documents.inbound.notFound"),
      },
    },
  },
  "/api/documents/inbound/{id}/chat": {
    post: {
      tags: ["Documents"],
      summary: "Chat about a document (streaming reply)",
      description:
        "v1.27.33 — sends a user turn and streams a grounded prose reply about ONE stored document as Server-Sent Events (`text/event-stream`, not JSON: one `data: <json>\\n\\n` frame per event). Frame `type` is `token` (a chunk of reply text), `done` (`{ type, conversationId?, messageId?, usage?, fixedFrom?, fixedUnsaved? }`, the last two as on `POST /api/insights/chat`), or `error` (`{ type, code, message }`); HTTP status is 200 even for a provider/refusal outcome (dispatch on the `error` frame). The reply is grounded ONLY in the document's indexed text — NO health snapshot, NO tools, NO other document. The document text is fenced as untrusted DATA (prompt-injection defence); the inbound message + every prior turn are injection-screened and the reply is dose/risk-screened + numerically grounded against the document's own figures. Available only for a content-indexed document (422 `documents.inbound.notIndexed` otherwise). Answers under the `documentAi` capability (403 with the capability envelope when it is closed; `consent.ai.required` for a provider that leaves the machine without an `ai_extraction` / `ai_full` receipt), budget- and rate-limited; no provider is the `documents.chat.provider.none` error frame. Reading the history (GET) stays available whatever the capability says. Omitting `conversationId` starts a new thread. Renders as plain text on the client (no markdown). Auth via cookie or Bearer.",
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "string" } },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: documentChatRequestSchema },
        },
      },
      responses: {
        "200": {
          description:
            "Server-Sent Events stream of `token` / `done` / `error` frames.",
          content: {
            "text/event-stream": {
              schema: {
                type: "string",
                description:
                  "SSE frames: `data: <json>\\n\\n`. See the operation description for the per-`type` frame shapes.",
              },
            },
          },
        },
        ...documentAiRefusals,
        ...stdResponses,
        ...notFoundResponse(
          "The document, or the conversation the body continues",
          "documents.inbound.notFound",
        ),
      },
    },
    get: {
      tags: ["Documents"],
      summary: "Read a document's chat history",
      description:
        "v1.27.33 — with `conversationId`, returns that one thread's messages (decrypted server-side, oldest-first, document- and owner-scoped); without it, the paginated list of the document's chat threads for the sheet's rail. A foreign / unknown id maps to 404 (never 403). Auth via cookie or Bearer.",
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "string" } },
        {
          name: "conversationId",
          in: "query",
          required: false,
          schema: { type: "string" },
          description: "When set, returns that thread's messages.",
        },
        {
          name: "cursor",
          in: "query",
          required: false,
          schema: { type: "string" },
          description: "List pagination cursor (id of the last item).",
        },
        {
          name: "limit",
          in: "query",
          required: false,
          schema: { type: "integer", minimum: 1, maximum: 50 },
        },
      ],
      responses: {
        ...recordRefusal(),
        "200": {
          description:
            "Either the conversation detail (with `messages`) or the paginated conversation list for the document.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z
                  .union([documentChatDetailSchema, documentChatListSchema])
                  .meta({ id: "DocumentChatHistoryResponse" }),
                "DocumentChatHistoryEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
        ...notFoundResponse(
          "The document or its conversation",
          "documents.inbound.notFound",
          "documents.chat.conversationNotFound",
        ),
      },
    },
  },
  "/api/documents/inbound/reindex": {
    post: {
      tags: ["Documents"],
      summary: "Index all documents for content search",
      description:
        "Enqueues a background job that content-indexes the caller's not-yet-indexed documents (one provider transcription each, bounded + resumable). Gated on the module, the `documentAi` capability (403 with the capability envelope), a configured vision provider (422 `documents.inbound.providerUnsupported` otherwise), and an `ai_extraction` / `ai_full` consent receipt when that provider leaves the machine (403 `consent.ai.required`). Returns immediately; the work runs off-request on the queue, which re-checks the capability before every read.",
      responses: {
        "200": {
          description:
            "How many live documents the enqueued backfill still has to index (0 when everything is indexed or no job was created).",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z
                  .object({ enqueued: z.number().int().nonnegative() })
                  .meta({ id: "DocumentReindexResponse" }),
                "DocumentReindexEnvelope",
              ),
            },
          },
        },
        ...documentAiRefusals,
        ...stdResponses,
      },
    },
  },
  "/api/documents/inbound/{id}/facts/{factId}": {
    patch: {
      tags: ["Documents"],
      summary: "Edit a staged fact before approval",
      description:
        "Corrects OCR / units / dates / codes on a pending fact. Clears `needsReview` (the values become user-asserted). The fact's resource type cannot change.",
      parameters: [
        { name: "id", in: "path", required: true, schema: { type: "string" } },
        {
          name: "factId",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      requestBody: {
        required: true,
        content: { "application/json": { schema: inboundFactEditRequest } },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The updated fact.",
          content: {
            "application/json": {
              schema: dataEnvelope(extractedFact, "ExtractedFactEnvelope"),
            },
          },
        },
        ...stdResponses,
        ...notFoundResponse("Fact", "documents.inbound.factNotFound"),
        "409": {
          description:
            "Only a pending fact can be edited; this one was already accepted or dismissed. `meta.errorCode` = `documents.inbound.factNotPending`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/documents/inbound/{id}/confirm": {
    post: {
      tags: ["Documents"],
      summary: "Confirm the review decisions",
      description:
        "The ONLY write path out of staging. Commits the user's approvals into the structured stores (labs / conditions / medications) and discards rejections. A low-confidence fact that was never edited cannot be approved (fail-closed). Idempotent (Idempotency-Key). Audits as `documents.inbound.confirm`." +
        " " +
        GUARDIAN_VAULT_NOTE,
      parameters: [
        idempotencyKeyParameter,
        {
          name: "id",
          in: "path",
          required: true,
          schema: { type: "string" },
        },
      ],
      requestBody: {
        required: true,
        content: { "application/json": { schema: inboundConfirmRequest } },
      },
      responses: {
        ...recordRefusal(),
        ...idempotentWrite(),
        "200": {
          description: "Per-decision outcome.",
          content: {
            "application/json": {
              schema: dataEnvelope(confirmResponse, "InboundConfirmEnvelope"),
            },
          },
        },
        ...stdResponses,
        ...notFoundResponse("Document", "documents.inbound.notFound"),
      },
    },
  },
};
