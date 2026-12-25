/**
 * #1403 — "Nothing more is written to the document" after a stop, held at the
 * bodies that write: the index (every way a read ends), the lab staging it
 * continues into, the stored summary and the extraction. What the provider was
 * paid for is still booked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));
vi.mock("@/lib/auth/audit", () => ({ auditLog: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: {
    inboundDocument: { updateMany: vi.fn(async () => ({ count: 1 })) },
    $transaction: vi.fn(async () => ({ id: "doc-1", facts: [] })),
  },
}));
vi.mock("@/lib/documents/ai-route-support", () => ({
  prepareVisionInput: vi.fn(),
  refundDocumentAiSlot: vi.fn(),
}));
vi.mock("@/lib/documents/auto-stage-labs", () => ({
  maybeAutoStageLabFacts: vi.fn(async () => ({
    staged: false,
    reason: "not-lab",
  })),
}));
vi.mock("@/lib/documents/content-index", () => ({
  upsertContentIndex: vi.fn(async () => ({ tokenCount: 3 })),
}));
vi.mock("@/lib/documents/index-document", () => ({
  recordIndexAttempt: vi.fn(),
}));
vi.mock("@/lib/documents/store", () => ({
  encryptDocumentSummary: (text: string) => text,
}));
vi.mock("@/lib/documents/describe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/documents/describe")>()),
  transcribeDocument: vi.fn(),
  runDocumentSummary: vi.fn(),
}));
vi.mock("@/lib/documents/extract", () => ({
  planInboundReads: vi.fn(async () => ({
    ok: true,
    partial: false,
    args: { chunks: ["Hemoglobin 13.9 g/dL"] },
  })),
  runInboundExtraction: vi.fn(),
}));
vi.mock("../store", () => ({
  RUN_STOPPED: { status: 409, errorCode: "aiRuns.stopped", message: "stopped" },
  settleAiRunBudget: vi.fn(),
}));

import { prisma } from "@/lib/db";
import { prepareVisionInput } from "@/lib/documents/ai-route-support";
import { maybeAutoStageLabFacts } from "@/lib/documents/auto-stage-labs";
import { upsertContentIndex } from "@/lib/documents/content-index";
import {
  runDocumentSummary,
  transcribeDocument,
} from "@/lib/documents/describe";
import { recordIndexAttempt } from "@/lib/documents/index-document";

import {
  runInboundExtraction,
  type InboundExtractionResult,
} from "@/lib/documents/extract";

import { executeDocumentExtract } from "../extract-run";
import { executeDocumentIndex } from "../index-run";
import type { DocumentTextPick, DocumentVisionPick } from "../run-support";
import { settleAiRunBudget } from "../store";
import { executeDocumentSummary } from "../summary-run";

const document = {
  id: "doc-1",
  kind: "OTHER",
  contentEncrypted: new Uint8Array([1]),
  contentCodec: "binary2",
  mimeType: "image/png",
  status: "STORED",
  aiReadDeferred: false,
};
const budget = {
  reserved: 900,
  dateKey: "2026-12-24",
  owner: "user" as const,
};
const pick = {
  entry: { instance: {}, providerType: "codex" },
  providerType: "codex",
  pdfSupported: false,
} as unknown as DocumentVisionPick;

/** The person's stop, reached when the test says so. */
let stopped: boolean;
const stillWanted = async () => !stopped;
const origin = { ipAddress: null, worker: true, stillWanted };
const STOPPED = { ok: false, errorCode: "aiRuns.stopped" };

const index = (input: Parameters<typeof executeDocumentIndex>[0]["input"]) =>
  executeDocumentIndex({ userId: "user-1", document, input, origin });
const vision = { mode: "vision" as const, pick, budget };

function nothingWritten() {
  expect(upsertContentIndex).not.toHaveBeenCalled();
  expect(recordIndexAttempt).not.toHaveBeenCalled();
  expect(maybeAutoStageLabFacts).not.toHaveBeenCalled();
  expect(prisma.inboundDocument.updateMany).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  stopped = false;
  vi.mocked(prepareVisionInput).mockResolvedValue({
    ok: true,
    mode: "images",
    images: [],
    documents: [],
  } as unknown as Awaited<ReturnType<typeof prepareVisionInput>>);
});

describe("a stopped index read", () => {
  it("writes nothing when the stop came during the transcription, and books the call", async () => {
    vi.mocked(transcribeDocument).mockImplementation(async () => {
      stopped = true;
      return { text: "Hemoglobin 13.9 g/dL" };
    });
    expect(await index(vision)).toMatchObject(STOPPED);
    nothingWritten();
    expect(settleAiRunBudget).toHaveBeenCalledWith(
      "user-1",
      budget,
      900,
      "codex",
    );
  });

  it("never asks the provider when the stop came while the pages were prepared", async () => {
    vi.mocked(prepareVisionInput).mockImplementation(async () => {
      stopped = true;
      return { ok: true, mode: "text", text: "Hemoglobin" } as Awaited<
        ReturnType<typeof prepareVisionInput>
      >;
    });
    expect(await index(vision)).toMatchObject(STOPPED);
    expect(transcribeDocument).not.toHaveBeenCalled();
    expect(settleAiRunBudget).toHaveBeenCalledWith("user-1", budget, 0, null);
    nothingWritten();
  });

  it("leaves no failure on the document when the call failed after the stop", async () => {
    vi.mocked(transcribeDocument).mockImplementation(async () => {
      stopped = true;
      throw new Error("provider down");
    });
    expect(await index(vision)).toMatchObject(STOPPED);
    nothingWritten();
  });

  it("does not index text the browser read", async () => {
    stopped = true;
    expect(await index({ mode: "text", text: "Hemoglobin" })).toMatchObject(
      STOPPED,
    );
    nothingWritten();
  });

  it("hands the lab staging the same question", async () => {
    vi.mocked(transcribeDocument).mockResolvedValue({ text: "Hemoglobin" });
    expect(await index(vision)).toMatchObject({ ok: true });
    expect(maybeAutoStageLabFacts).toHaveBeenCalledWith(
      "user-1",
      "doc-1",
      expect.objectContaining({ stillWanted }),
    );
  });
});

describe("a stopped summary", () => {
  it("is not stored, and its call is booked", async () => {
    vi.mocked(runDocumentSummary).mockImplementation(async () => {
      stopped = true;
      return { summary: "A letter.", blocked: null };
    });
    const outcome = await executeDocumentSummary({
      userId: "user-1",
      document,
      input: vision,
      output: "summary",
      locale: "en",
      persist: { replaceExisting: true },
      origin,
    });
    expect(outcome).toMatchObject(STOPPED);
    nothingWritten();
    expect(settleAiRunBudget).toHaveBeenCalledExactlyOnceWith(
      "user-1",
      budget,
      900,
      "codex",
    );
  });
});

describe("a stopped extraction", () => {
  const extract = () =>
    executeDocumentExtract({
      userId: "user-1",
      document,
      input: {
        mode: "stored",
        text: "Hemoglobin 13.9 g/dL",
        pick: pick as unknown as DocumentTextPick,
        budget,
      },
      origin,
    });
  const read = {
    facts: [],
    incomplete: false,
    providerType: "codex",
    reportDate: null,
  } as unknown as InboundExtractionResult;

  it("stages no values when the stop came during the read", async () => {
    vi.mocked(runInboundExtraction).mockImplementation(async () => {
      stopped = true;
      return read;
    });
    expect(await extract()).toMatchObject(STOPPED);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    nothingWritten();
  });

  it("stages them when nobody stopped it", async () => {
    vi.mocked(runInboundExtraction).mockResolvedValue(read);
    expect(await extract()).toMatchObject({ ok: true });
    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });
});
