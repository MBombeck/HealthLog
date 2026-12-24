/**
 * v1.25 — inbound clinical document by id: detail + metadata edit + discard.
 *
 * GET returns the document plus its staged facts for the review screen.
 * PATCH renames / recategorises / sets the user filing date (no mass
 * assignment; `userId` from the session feeds the `where`).
 * DELETE soft-deletes (tombstone) and marks the document DISCARDED — facts
 * already approved into the structured stores are independent rows and stay.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import { prisma } from "@/lib/db";
import {
  loadConditionLinks,
  loadDocumentEncounterLinks,
  loadDocumentImagingLinks,
  loadDocumentVaccinationLinks,
  narrowOwnedEncounterIds,
  narrowOwnedEpisodeIds,
  narrowOwnedVaccinationIds,
  replaceConditionLinks,
  replaceEncounterLinks,
  replaceVaccinationLinks,
} from "@/lib/documents/links";
import { actingDomainVisibility } from "@/lib/sharing/acting-domains";
import {
  markerIndexForFacts,
  serialiseDocumentDetail,
} from "@/lib/documents/store";
import { liveDocumentRuns } from "@/lib/documents/ai-runs/store";
import { attachOwnerSourceUrls } from "@/lib/documents/source-url";
import { documentAiJobFailures } from "@/lib/ai/job-failure/read";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { checkRateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import {
  documentUpdateSchema,
  toContentIndexSource,
} from "@/lib/validations/inbound-documents";
import type { Prisma } from "@/generated/prisma/client";
import { dateOnlyAtNoonUtc } from "@/lib/tz/date-only";
import { withRelated } from "@/lib/links/related";

type RouteParams = { params: Promise<{ id: string }> };

export const dynamic = "force-dynamic";

/**
 * Edit / discard are the owner's, or a managed profile's guardian's, so a
 * generous per-person ceiling is just a self-DoS backstop. PATCH and DELETE
 * share one write bucket, keyed on the person editing: a guardian spends their
 * own allowance, not the record's.
 */
const WRITE_LIMIT_PER_HOUR = 240;
const WRITE_WINDOW_MS = 60 * 60 * 1000;

/** Shared 429 helper for the mutating routes, keyed on the acting person. */
async function enforceWriteRateLimit(
  actorId: string,
): Promise<Response | null> {
  const rl = await checkRateLimit(
    `documents-write:${actorId}`,
    WRITE_LIMIT_PER_HOUR,
    WRITE_WINDOW_MS,
  );
  if (rl.allowed) return null;
  const response = apiError("Too many requests. Try again later.", 429, {
    errorCode: "documents.inbound.rateLimited",
  });
  for (const [k, v] of Object.entries(rateLimitHeaders(rl))) {
    response.headers.set(k, v);
  }
  return response;
}

/**
 * GET — one document of the record, with its facts and condition links.
 *
 * v1.36.x — delegable. The list beside it is; opening a row from that list is
 * the same read one document deeper, and a vault whose rows cannot be opened
 * is a vault the delegate can only count. The row is fetched under the
 * resolved user id before anything is serialised, so the substitution reaches
 * the query rather than a filter after it.
 *
 * The PATCH and DELETE below declare `"guardian"` (#1403). Retyping a
 * document, relabelling it and deleting it are edits, and an edit stays with
 * the owner and, on a managed profile, with its guardian — never with an
 * adult's delegate, at any level, including of a document they have just read.
 */
export const GET = apiHandler(
  async (_request: NextRequest, { params }: RouteParams) => {
    const auth = await requireRecordAuth("read", "documents");
    const { user, grantId } = auth;
    const gate = await requireModuleEnabled(user.id, "inboundDocuments");
    if (!gate.enabled) return gate.response;

    const { id } = await params;
    const document = await prisma.inboundDocument.findFirst({
      where: { id, userId: user.id, deletedAt: null },
      omit: { contentEncrypted: true },
      include: { facts: { orderBy: { createdAt: "asc" } } },
    });
    if (!document) {
      return apiError("Document not found", 404, {
        errorCode: "documents.inbound.notFound",
      });
    }

    // The doses a page records live in the health background, not in the
    // vault. A grant that opened the vault was never consent for that side
    // of the seam, so the list is withheld (null) rather than read.
    // The imaging exams live in the labs section: withheld the same way.
    const visible = await actingDomainVisibility(prisma, grantId);
    const [links, visitLinks, doseLinks, examLinks, contentIndex, thumbnail] =
      await Promise.all([
        loadConditionLinks(user.id, [document.id]),
        loadDocumentEncounterLinks(user.id, [document.id]),
        visible("profile")
          ? loadDocumentVaccinationLinks(user.id, [document.id])
          : Promise.resolve(null),
        visible("labs")
          ? loadDocumentImagingLinks(user.id, [document.id])
          : Promise.resolve(null),
        prisma.documentContentIndex.findUnique({
          where: { documentId: document.id },
          select: { source: true },
        }),
        prisma.documentThumbnail.findUnique({
          where: { documentId: document.id },
          select: { id: true },
        }),
      ]);

    annotate({
      action: { name: "documents.inbound.get" },
      meta: { documentId: id, facts: document.facts.length },
    });

    const detail = serialiseDocumentDetail(
      document,
      document.facts,
      links.get(document.id) ?? [],
      contentIndex !== null,
      toContentIndexSource(contentIndex?.source),
      thumbnail !== null,
      visitLinks.get(document.id) ?? [],
      doseLinks === null ? null : (doseLinks.get(document.id) ?? []),
      // v1.43 — the marker each pending lab value resolves to, or choices.
      await markerIndexForFacts(user.id, document.facts),
      // #1404 — why background AI work on this document stopped, if it did.
      await documentAiJobFailures(user.id, document.id),
    );
    detail.aiRun =
      (await liveDocumentRuns(user.id, [document.id])).get(document.id) ?? null;
    // #1394 — the archive link, for the owner on their own record only.
    await attachOwnerSourceUrls(auth, [{ dto: detail, row: document }]);

    detail.imagingLinks =
      examLinks === null ? null : (examLinks.get(document.id) ?? []);

    return apiSuccess(
      await withRelated(prisma, detail, {
        userId: user.id,
        grantId,
        kind: "document",
        id: document.id,
      }),
    );
  },
);

export const PATCH = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const auth = await requireRecordAuth("guardian", "documents");
    const { user, actor, grantId } = auth;
    const gate = await requireModuleEnabled(user.id, "inboundDocuments");
    if (!gate.enabled) return gate.response;

    const limited = await enforceWriteRateLimit(actor.id);
    if (limited) return limited;

    const { id } = await params;

    const parsed = await parseJsonBody(request, documentUpdateSchema, {
      errorCode: "documents.inbound.invalidUpdate",
      message: "Invalid document update",
    });
    if (!parsed.ok) return parsed.error;

    const existing = await prisma.inboundDocument.findFirst({
      where: { id, userId: user.id, deletedAt: null },
      select: { id: true },
    });
    if (!existing) {
      return apiError("Document not found", 404, {
        errorCode: "documents.inbound.notFound",
      });
    }

    // The links reach into other sections of the record. A guardian's grant
    // is MANAGE and so always the whole record, but the rule is checked here
    // rather than assumed: a section the grant does not cover answers like a
    // foreign id would.
    const visible = await actingDomainVisibility(prisma, grantId);

    // Replace-set condition links: every episode id must be a LIVE episode
    // of the record — a foreign/unknown id gets a 404-shaped refusal.
    let nextEpisodeIds: string[] | undefined;
    if (parsed.data.episodeIds !== undefined) {
      if (!visible("illness")) {
        return apiError("Episode not found", 404, {
          errorCode: "documents.inbound.episodeNotFound",
        });
      }
      const narrowed = await narrowOwnedEpisodeIds(
        user.id,
        parsed.data.episodeIds,
      );
      if (narrowed === null) {
        return apiError("Episode not found", 404, {
          errorCode: "documents.inbound.episodeNotFound",
        });
      }
      nextEpisodeIds = narrowed;
    }

    // Replace-set visit links, same semantics and same refusal.
    let nextEncounterIds: string[] | undefined;
    if (parsed.data.encounterIds !== undefined) {
      if (!visible("profile")) {
        return apiError("Visit not found", 404, {
          errorCode: "documents.inbound.encounterNotFound",
        });
      }
      const narrowed = await narrowOwnedEncounterIds(
        user.id,
        parsed.data.encounterIds,
      );
      if (narrowed === null) {
        return apiError("Visit not found", 404, {
          errorCode: "documents.inbound.encounterNotFound",
        });
      }
      nextEncounterIds = narrowed;
    }

    // Replace-set vaccination links, same semantics and same refusal. The
    // table is the one the dose's own form writes from the other end.
    let nextVaccinationIds: string[] | undefined;
    if (parsed.data.vaccinationIds !== undefined) {
      if (!visible("profile")) {
        return apiError("Vaccination not found", 404, {
          errorCode: "documents.inbound.vaccinationNotFound",
        });
      }
      const narrowed = await narrowOwnedVaccinationIds(
        user.id,
        parsed.data.vaccinationIds,
      );
      if (narrowed === null) {
        return apiError("Vaccination not found", 404, {
          errorCode: "documents.inbound.vaccinationNotFound",
        });
      }
      nextVaccinationIds = narrowed;
    }

    // No mass assignment — each editable column is set explicitly only when
    // the client sent it. `userId` is never a body field.
    const data: Prisma.InboundDocumentUpdateInput = {};
    if (parsed.data.title !== undefined) data.title = parsed.data.title;
    if (parsed.data.kind !== undefined) data.kind = parsed.data.kind;
    if (parsed.data.documentDate !== undefined) {
      data.documentDate = parsed.data.documentDate
        ? dateOnlyAtNoonUtc(parsed.data.documentDate)
        : null;
    }

    if (Object.keys(data).length > 0) {
      await prisma.inboundDocument.update({
        where: { id: existing.id },
        data,
      });
    }
    if (nextEpisodeIds !== undefined) {
      await replaceConditionLinks(prisma, user.id, existing.id, nextEpisodeIds);
    }
    if (nextEncounterIds !== undefined) {
      await replaceEncounterLinks(
        prisma,
        user.id,
        existing.id,
        nextEncounterIds,
      );
    }

    if (nextVaccinationIds !== undefined) {
      await replaceVaccinationLinks(
        prisma,
        user.id,
        existing.id,
        nextVaccinationIds,
      );
    }

    const document = await prisma.inboundDocument.findFirstOrThrow({
      where: { id: existing.id },
      omit: { contentEncrypted: true },
      include: { facts: { orderBy: { createdAt: "asc" } } },
    });
    // The answer the GET gives: the dose list is withheld (null) where the
    // grant does not open the health background.
    const [links, visitLinks, doseLinks, contentIndex, thumbnail] =
      await Promise.all([
        loadConditionLinks(user.id, [document.id]),
        loadDocumentEncounterLinks(user.id, [document.id]),
        visible("profile")
          ? loadDocumentVaccinationLinks(user.id, [document.id])
          : Promise.resolve(null),
        prisma.documentContentIndex.findUnique({
          where: { documentId: document.id },
          select: { source: true },
        }),
        prisma.documentThumbnail.findUnique({
          where: { documentId: document.id },
          select: { id: true },
        }),
      ]);

    const touched = [
      ...Object.keys(data),
      ...(nextEpisodeIds !== undefined ? ["episodeIds"] : []),
      ...(nextEncounterIds !== undefined ? ["encounterIds"] : []),
      ...(nextVaccinationIds !== undefined ? ["vaccinationIds"] : []),
    ];

    await auditLog("documents.inbound.update", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: {
        documentId: existing.id,
        fields: touched,
      },
    });

    annotate({
      action: { name: "documents.inbound.update" },
      meta: { documentId: existing.id, fields: touched.join(",") },
    });

    const detail = serialiseDocumentDetail(
      document,
      document.facts,
      links.get(document.id) ?? [],
      contentIndex !== null,
      toContentIndexSource(contentIndex?.source),
      thumbnail !== null,
      visitLinks.get(document.id) ?? [],
      doseLinks === null ? null : (doseLinks.get(document.id) ?? []),
      null,
      await documentAiJobFailures(user.id, document.id),
    );
    await attachOwnerSourceUrls(auth, [{ dto: detail, row: document }]);
    return apiSuccess(detail);
  },
);

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user, actor } = await requireRecordAuth("guardian", "documents");
    const gate = await requireModuleEnabled(user.id, "inboundDocuments");
    if (!gate.enabled) return gate.response;

    const limited = await enforceWriteRateLimit(actor.id);
    if (limited) return limited;

    const { id } = await params;
    const document = await prisma.inboundDocument.findFirst({
      where: { id, userId: user.id, deletedAt: null },
      select: { id: true },
    });
    if (!document) {
      return apiError("Document not found", 404, {
        errorCode: "documents.inbound.notFound",
      });
    }

    await prisma.inboundDocument.update({
      where: { id: document.id },
      data: { deletedAt: new Date(), status: "DISCARDED" },
    });

    await auditLog("documents.inbound.discard", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: { documentId: document.id },
    });

    annotate({
      action: { name: "documents.inbound.discard" },
      meta: { documentId: document.id },
    });

    return apiSuccess({ id: document.id, discarded: true });
  },
);
