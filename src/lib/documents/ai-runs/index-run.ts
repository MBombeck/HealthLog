/**
 * "Read with AI" for one stored document: the body both the synchronous index
 * route and the background run execute, so the two paths cannot drift.
 *
 * Vision mode decrypts the stored original, makes one provider transcription
 * call against a reservation the caller already took, and indexes the text.
 * Text mode indexes text the browser read on the device (no provider call).
 * Both then record the attempt, lift an import's hold on automatic reading,
 * and continue into the same lab staging the automatic index worker runs.
 *
 * Every failure comes back as the outcome the route has always answered with
 * (status, message, `documents.inbound.*` code); the caller renders it as a
 * response or stores it on the run.
 */
import type { OcrSchedule } from "@/lib/documents/ocr-plan";
import { AI_BUDGETS } from "@/lib/ai/ai-budgets";
import type { ProviderChainType } from "@/lib/ai/provider-chain";
import { auditLog } from "@/lib/auth/audit";
import { prisma } from "@/lib/db";
import {
  prepareVisionInput,
  refundDocumentAiSlot,
  type LoadedDocument,
} from "@/lib/documents/ai-route-support";
import { maybeAutoStageLabFacts } from "@/lib/documents/auto-stage-labs";
import { upsertContentIndex } from "@/lib/documents/content-index";
import {
  DocumentDescribeError,
  transcribeDocument,
} from "@/lib/documents/describe";
import { recordIndexAttempt } from "@/lib/documents/index-document";
import { LOCAL_MAX_PAGES } from "@/lib/documents/local-extract";
import type { requireDocumentVisionProvider } from "@/lib/documents/provider-order";
import { annotate } from "@/lib/logging/context";

import {
  pdfRendererUnavailable,
  pdfRenderFailed,
  providerReadFailure,
  readerBusyFailure,
  readWasStopped,
  type RunOrigin,
} from "./run-support";
import { RUN_STOPPED, settleAiRunBudget } from "./store";
import type {
  AiRunBudget,
  AiRunOutcome,
  DocumentIndexRunResult,
} from "./types";

export type DocumentVisionPick = Awaited<
  ReturnType<typeof requireDocumentVisionProvider>
>;

/**
 * The most sequential model calls one read makes: the transcription, then the
 * lab staging read with its one corrective retry.
 */
export const DOCUMENT_INDEX_MODEL_CALLS = 3;

/** The tokens a vision read reserves before it is dispatched. */
export const DOCUMENT_INDEX_RESERVE_TOKENS =
  AI_BUDGETS.documentTranscribe.maxTokens;

/** Who asked: a request (with its client address) or a background run. */
export interface IndexOrigin extends RunOrigin {
  /**
   * A background run's deadline, which the lab staging after the index plans
   * its reads against. A request has none: the staging then makes at most
   * `SYNC_EXTRACT_MAX_READS` reads and reports what it left out.
   */
  schedule?: OcrSchedule;
}

export type DocumentIndexInput =
  | { mode: "text"; text: string }
  | { mode: "vision"; pick: DocumentVisionPick; budget: AiRunBudget };

/** A failure in the shape the route would answer with (`errorCode` literal, so the catalogue guard reads it). */
const failure = (f: {
  status: number;
  message: string;
  errorCode: string;
}): AiRunOutcome<never> => ({ ok: false, ...f });

/**
 * A read that found nothing: the reason is kept on the document (#776) so the
 * detail view can explain the missing index after the toast is gone, unless
 * the person stopped the read, which writes nothing more to it.
 */
async function failedAttempt(
  ids: { userId: string; documentId: string; origin: IndexOrigin },
  reason: Extract<
    Parameters<typeof recordIndexAttempt>[2],
    { indexed: false }
  >["reason"],
  outcome: AiRunOutcome<never>,
): Promise<AiRunOutcome<never>> {
  if (await readWasStopped(ids.origin)) return { ok: false, ...RUN_STOPPED };
  await recordIndexAttempt(ids.userId, ids.documentId, {
    indexed: false,
    reason,
  });
  return outcome;
}

async function finishIndex(
  userId: string,
  documentId: string,
  source: "vision" | "text-ocr" | "local-pdf",
  tokenCount: number,
  origin: IndexOrigin,
): Promise<AiRunOutcome<DocumentIndexRunResult>> {
  // Refs #776 — the manual read is the second writer of the attempt record
  // (the auto job + backfill share `indexLoadedDocument`): a success clears
  // any stored failure reason so the detail view stops explaining a problem
  // that no longer exists.
  await recordIndexAttempt(userId, documentId, {
    indexed: true,
    source,
    tokenCount,
  });
  // Read with AI is the person reading the document on purpose, so an
  // import's hold on automatic AI reading (`aiRead=defer`) ends here, before
  // the lab staging below that would otherwise refuse it.
  await prisma.inboundDocument.updateMany({
    where: { id: documentId, userId, aiReadDeferred: true },
    data: { aiReadDeferred: false },
  });
  await auditLog("documents.inbound.index", {
    userId,
    // A background run has no request left to attribute the action from.
    ...(origin.worker ? { actorUserId: userId } : {}),
    ipAddress: origin.ipAddress,
    details: { documentId, source, tokens: tokenCount },
  });
  annotate({
    action: { name: "documents.contentIndex.upsert" },
    meta: { documentId, source, tokens: tokenCount },
  });
  // A manual read continues into the SAME lab staging the automatic index
  // worker performs, so a skipped or failed auto run is recoverable per
  // document without a re-upload. Every guard lives inside the helper (both
  // modules on, still STORED with no facts, provider + consent, looks like a
  // lab report) — a non-lab document is a tagged no-op, and a staging failure
  // never fails the index that just succeeded.
  const staging = await maybeAutoStageLabFacts(userId, documentId, {
    schedule: origin.schedule,
    stillWanted: origin.stillWanted,
  }).catch(() => null);
  const labFactsStaged = staging?.staged === true ? staging.facts : 0;
  return {
    ok: true,
    data: { documentId, indexed: true, tokenCount, labFactsStaged },
  };
}

/** Index one owned document. The caller has authorised and charged the read. */
export async function executeDocumentIndex(args: {
  userId: string;
  document: LoadedDocument;
  input: DocumentIndexInput;
  origin: IndexOrigin;
}): Promise<AiRunOutcome<DocumentIndexRunResult>> {
  const { userId, document, input, origin } = args;
  const ids = { userId, documentId: document.id, origin };

  if (input.mode === "text") {
    if (await readWasStopped(origin)) return { ok: false, ...RUN_STOPPED };
    const { tokenCount } = await upsertContentIndex({
      userId,
      documentId: document.id,
      text: input.text,
      source: "text-ocr",
      providerType: null,
    });
    return finishIndex(userId, document.id, "text-ocr", tokenCount, origin);
  }

  const { pick, budget } = input;
  const servedBy = pick.entry.providerType as ProviderChainType;

  // A text-layer read here IS the index, so it takes every page the local
  // text index would, not only the pages a vision read is capped to.
  const vision = await prepareVisionInput(document, pick.pdfSupported, {
    textLayerPages: LOCAL_MAX_PAGES,
  });
  if (!vision.ok) {
    // Preparation failed before any provider dispatch — the reservation and
    // the slot go back.
    await settleAiRunBudget(userId, budget, 0, null);
    await refundDocumentAiSlot(userId);
    // A busy reader says nothing about the document: no attempt is recorded.
    if (vision.reason === "readerBusy") return readerBusyFailure();
    if (vision.reason === "pdfRendererUnavailable") {
      // The recorded reason keeps its name: a provider that takes PDF files
      // whole would read this scan, and the stored outcome is a wire value.
      return failedAttempt(
        ids,
        "pdf-needs-anthropic",
        pdfRendererUnavailable(),
      );
    }
    if (vision.reason === "rasterFailed") {
      return failedAttempt(ids, "raster-failed", pdfRenderFailed());
    }
    if (vision.reason === "fileType") {
      return failedAttempt(
        ids,
        "local-unsupported",
        failure({
          status: 422,
          message: "This document can't be scanned. Use local OCR (text mode).",
          errorCode: "documents.inbound.fileType",
        }),
      );
    }
    return failedAttempt(
      ids,
      "decrypt-error",
      failure({
        status: 422,
        message: "Couldn't read the stored document.",
        errorCode: "documents.inbound.extractFailed",
      }),
    );
  }
  // Stopped while the pages were prepared: the provider is never asked.
  if (await readWasStopped(origin)) {
    await settleAiRunBudget(userId, budget, 0, null);
    return { ok: false, ...RUN_STOPPED };
  }

  if (vision.mode === "text") {
    // #1311 — this server cannot render the PDF, and its text layer is the
    // reading: indexed as the local text read it is, with no provider call.
    // The reservation goes back; the slot stays spent on the read.
    await settleAiRunBudget(userId, budget, 0, null);
    const { tokenCount } = await upsertContentIndex({
      userId,
      documentId: document.id,
      text: vision.text,
      source: "local-pdf",
      providerType: null,
    });
    return finishIndex(userId, document.id, "local-pdf", tokenCount, origin);
  }

  let text: string;
  try {
    ({ text } = await transcribeDocument({
      provider: pick.entry.instance,
      providerType: pick.providerType,
      images: vision.images,
      documents: vision.documents,
    }));
  } catch (err) {
    await settleAiRunBudget(userId, budget, 0, null);
    if (err instanceof DocumentDescribeError) {
      return failedAttempt(
        ids,
        "provider-error",
        failure({
          status: 422,
          message: "Couldn't read the document. Try a clearer copy.",
          errorCode: "documents.inbound.extractFailed",
        }),
      );
    }
    annotate({
      action: { name: "documents.contentIndex.failed" },
      meta: { reason: "provider_error", mode: "vision" },
    });
    return failedAttempt(
      ids,
      "provider-error",
      providerReadFailure(
        err,
        failure({
          status: 502,
          message: "Couldn't read the document. Try a clearer copy.",
          errorCode: "documents.inbound.extractFailed",
        }),
      ),
    );
  }
  await settleAiRunBudget(userId, budget, budget.reserved, servedBy);

  // Refs #776 — the empty-transcription guard, same contract as the auto
  // path (`tryProviderIndex`): a provider answer with no text must never
  // become a "successful" empty index. The spend stays charged (the
  // provider was called); the honest answer is an error plus the recorded
  // reason.
  if (text.trim().length === 0) {
    return failedAttempt(
      ids,
      "empty-transcription",
      failure({
        status: 422,
        message:
          "The provider returned no text for this document. Try a clearer copy.",
        errorCode: "documents.inbound.extractFailed",
      }),
    );
  }
  if (await readWasStopped(origin)) return { ok: false, ...RUN_STOPPED };
  const { tokenCount } = await upsertContentIndex({
    userId,
    documentId: document.id,
    text,
    source: "vision",
    providerType: pick.providerType,
  });
  return finishIndex(userId, document.id, "vision", tokenCount, origin);
}
