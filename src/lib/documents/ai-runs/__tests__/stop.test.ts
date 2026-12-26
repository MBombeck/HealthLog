import { beforeEach, describe, expect, it, vi } from "vitest";

const findFirst = vi.fn();
const findMany = vi.fn();
const findUnique = vi.fn();
const updateMany = vi.fn();
const docUpdateMany = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    documentAiRun: { findFirst, findMany, findUnique, updateMany },
    inboundDocument: { updateMany: docUpdateMany },
  },
}));
const reconcileSpend = vi.fn();
vi.mock("@/lib/ai/coach/budget", () => ({
  reconcileSpend: (...a: unknown[]) => reconcileSpend(...a),
}));
const refundRateLimit = vi.fn();
vi.mock("@/lib/rate-limit", () => ({
  refundRateLimit: (...a: unknown[]) => refundRateLimit(...a),
}));

const { stopAiRun } = await import("../stop");
const { isRunWanted, liveDocumentRuns } = await import("../store");
const { readWasStopped } = await import("../run-support");

const RUN = {
  id: "run-1",
  kind: "DOCUMENT_SUMMARY",
  documentId: "doc-1",
  paramsJson: {
    mode: "vision",
    budget: { reserved: 900, dateKey: "2026-12-24", owner: "user" },
    summary: { persist: true },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  findFirst.mockResolvedValue({ documentId: "doc-1" });
  findMany.mockResolvedValue([RUN]);
  docUpdateMany.mockResolvedValue({ count: 1 });
});

describe("stopAiRun", () => {
  it("ends a queued run, returns its reservation and frees the summary", async () => {
    updateMany.mockResolvedValue({ count: 1 });
    expect(await stopAiRun("user-1", "run-1")).toEqual({ stopped: true });
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "run-1", status: "QUEUED" },
        data: expect.objectContaining({ errorCode: "aiRuns.stopped" }),
      }),
    );
    expect(reconcileSpend).toHaveBeenCalledWith(
      "user-1",
      900,
      0,
      "2026-12-24",
      0,
      expect.anything(),
    );
    expect(docUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "doc-1", userId: "user-1", summaryState: "PENDING" },
        data: { summaryState: "NONE" },
      }),
    );
  });

  it.each([
    ["DOCUMENT_EXTRACT", "documents-inbound:user-1"],
    ["LABS_OCR_EXTRACT", "labs-ocr:user-1"],
    ["SUPPLEMENT_LABEL_EXTRACT", "supplement-label:user-1"],
  ])("gives a queued %s its hourly slot back", async (kind, bucket) => {
    findMany.mockResolvedValue([{ ...RUN, kind }]);
    updateMany.mockResolvedValue({ count: 1 });
    await stopAiRun("user-1", "run-1");
    expect(refundRateLimit).toHaveBeenCalledExactlyOnceWith(bucket);
  });

  it("ends a running run and leaves its spend to the worker", async () => {
    updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    expect(await stopAiRun("user-1", "run-1")).toEqual({ stopped: true });
    expect(reconcileSpend).not.toHaveBeenCalled();
    expect(refundRateLimit).not.toHaveBeenCalled();
  });

  it("answers stopped: false for a run that had ended, and touches nothing", async () => {
    updateMany.mockResolvedValue({ count: 0 });
    expect(await stopAiRun("user-1", "run-1")).toEqual({ stopped: false });
    expect(docUpdateMany).not.toHaveBeenCalled();
  });

  it("ends every other live read of the same document with it", async () => {
    findMany.mockResolvedValue([RUN, { ...RUN, id: "run-2" }]);
    updateMany.mockResolvedValue({ count: 1 });
    expect(await stopAiRun("user-1", "run-1")).toEqual({ stopped: true });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: "user-1",
          status: { in: ["QUEUED", "RUNNING"] },
          documentId: "doc-1",
        },
      }),
    );
    expect(updateMany.mock.calls.map(([args]) => args.where.id)).toEqual([
      "run-1",
      "run-2",
    ]);
    expect(reconcileSpend).toHaveBeenCalledTimes(2);
  });

  it("ends only itself when the run reads no stored document", async () => {
    findFirst.mockResolvedValue({ documentId: null });
    findMany.mockResolvedValue([{ ...RUN, documentId: null }]);
    updateMany.mockResolvedValue({ count: 1 });
    expect(await stopAiRun("user-1", "run-1")).toEqual({ stopped: true });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "run-1" }),
      }),
    );
    expect(docUpdateMany).not.toHaveBeenCalled();
  });

  it("finds only the record's own run", async () => {
    findFirst.mockResolvedValue(null);
    expect(await stopAiRun("user-2", "run-1")).toBeNull();
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "run-1", userId: "user-2" } }),
    );
    expect(findMany).not.toHaveBeenCalled();
    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe("a read whose run was stopped", () => {
  it("is not written: the origin says so once the run has ended", async () => {
    findUnique.mockResolvedValue({
      status: "FAILED",
      errorCode: "aiRuns.stopped",
    });
    const origin = { stillWanted: () => isRunWanted("run-1") };
    expect(await readWasStopped(origin)).toBe(true);
    findUnique.mockResolvedValue(null);
    expect(await readWasStopped(origin)).toBe(true);
    findUnique.mockResolvedValue({ status: "RUNNING", errorCode: null });
    expect(await readWasStopped(origin)).toBe(false);
    // Timed out is not stopped: a late answer is still what was asked for.
    findUnique.mockResolvedValue({
      status: "FAILED",
      errorCode: "aiRuns.timedOut",
    });
    expect(await readWasStopped(origin)).toBe(false);
    // A request without a run is never stopped.
    expect(await readWasStopped({})).toBe(false);
  });
});

describe("liveDocumentRuns", () => {
  it("maps each document of a page to its newest live run in one query", async () => {
    findMany.mockResolvedValue([
      { id: "old", documentId: "doc-1", status: "RUNNING" },
      { id: "new", documentId: "doc-1", status: "QUEUED" },
      { id: "x", documentId: "doc-2", status: "RUNNING" },
    ]);
    const live = await liveDocumentRuns("user-1", ["doc-1", "doc-2", "doc-3"]);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(live.get("doc-1")).toEqual({ id: "new", phase: "queued" });
    expect(live.get("doc-2")).toEqual({ id: "x", phase: "running" });
    expect(live.has("doc-3")).toBe(false);
  });

  it("asks nothing for an empty page", async () => {
    expect((await liveDocumentRuns("user-1", [])).size).toBe(0);
    expect(findMany).not.toHaveBeenCalled();
  });
});
