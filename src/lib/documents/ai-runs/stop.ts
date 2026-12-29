/** The person stops a background read of their document (#1403). */
import { prisma } from "@/lib/db";
import { refundDocumentAiSlot } from "@/lib/documents/ai-route-support";
import { refundLabsOcrSlot } from "@/lib/labs/ocr-rate-limit";
import { refundSupplementLabelSlot } from "@/lib/medications/ingredients/label-rate-limit";

import { RUN_STOPPED, failAiRun, settleAiRunBudget } from "./store";
import {
  servedRunKind,
  type AiRunParams,
  type DocumentAiRunKindValue,
} from "./types";

/** The hourly slot the route charged for each kind of run. */
const REFUND_SLOT: Record<
  DocumentAiRunKindValue,
  (userId: string) => Promise<void>
> = {
  DOCUMENT_INDEX: refundDocumentAiSlot,
  DOCUMENT_SUMMARY: refundDocumentAiSlot,
  DOCUMENT_SUGGEST: refundDocumentAiSlot,
  DOCUMENT_EXTRACT: refundDocumentAiSlot,
  LABS_OCR_EXTRACT: refundLabsOcrSlot,
  SUPPLEMENT_LABEL_EXTRACT: refundSupplementLabelSlot,
};

/**
 * Stop a read: the run named, and every other queued or running read of the
 * same document (a summary beside an extraction), since the person asked for
 * the reading to stop and the card shows one state. A queued run never starts
 * and its reservation and hourly slot go back; a running one ends now, and what the call in
 * flight still returns is thrown away, because every read asks `isRunWanted`
 * before it writes to the document. Null when there is no such run, false
 * when nothing was left to stop.
 */
export async function stopAiRun(
  userId: string,
  id: string,
): Promise<{ stopped: boolean } | null> {
  const run = await prisma.documentAiRun.findFirst({
    where: { id, userId },
    select: { documentId: true },
  });
  if (!run) return null;
  const live = await prisma.documentAiRun.findMany({
    where: {
      userId,
      status: { in: ["QUEUED", "RUNNING"] },
      ...(run.documentId ? { documentId: run.documentId } : { id }),
    },
    select: { id: true, kind: true, documentId: true, paramsJson: true },
  });
  let stopped = false;
  for (const one of live) {
    if (await endRun(userId, one)) stopped = true;
  }
  return { stopped };
}

async function endRun(
  userId: string,
  run: {
    id: string;
    kind: string;
    documentId: string | null;
    paramsJson: unknown;
  },
): Promise<boolean> {
  const params = run.paramsJson as AiRunParams | null;
  const queued = await failAiRun(run.id, RUN_STOPPED, "QUEUED");
  if (queued) {
    await settleAiRunBudget(userId, params?.budget, 0, null);
    await REFUND_SLOT[servedRunKind(run.kind)](userId);
  }
  const ended = queued || (await failAiRun(run.id, RUN_STOPPED, "RUNNING"));
  if (ended && run.documentId && params?.summary?.persist) {
    // Back to "no summary yet": it was not wanted, so nothing failed.
    await prisma.inboundDocument.updateMany({
      where: { id: run.documentId, userId, summaryState: "PENDING" },
      data: { summaryState: "NONE" },
    });
  }
  return ended;
}
