import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));

import { annotate } from "@/lib/logging/context";

import { settledForOlderApps, skipsByReason } from "../final-reasons";

beforeEach(() => vi.mocked(annotate).mockClear());

const IPHONE = "HealthLog-iOS/1.8.0 (dev.healthlog.app)";
const request = (userAgent?: string, reasons?: string) =>
  new Request("http://localhost/api/workouts/batch", {
    method: "POST",
    headers: {
      ...(userAgent && { "user-agent": userAgent }),
      ...(reasons !== undefined && { "X-HealthLog-Final-Reasons": reasons }),
    },
  });

const answer = {
  processed: 3,
  inserted: 0,
  duplicates: 1,
  skipped: [
    { index: 0, reason: "new" },
    { index: 2, reason: "old" },
  ],
  entries: [
    { index: 0, status: "skipped", reason: "new" },
    { index: 1, status: "duplicate" },
    { index: 2, status: "skipped", reason: "old" },
  ],
};
const firstStatus = (req: Request, mayTell?: (index: number) => boolean) =>
  settledForOlderApps(req, answer, ["new"], mayTell).entries[0]?.status;

describe("settledForOlderApps()", () => {
  it("tells an iPhone app `duplicate` for a reason it does not name", () => {
    expect(settledForOlderApps(request(IPHONE), answer, ["new"])).toEqual({
      processed: 3,
      inserted: 0,
      duplicates: 2,
      skipped: [{ index: 2, reason: "old" }],
      entries: [
        { index: 0, status: "duplicate", reason: "new" },
        { index: 1, status: "duplicate" },
        { index: 2, status: "skipped", reason: "old" },
      ],
    });
    expect(annotate).toHaveBeenCalledWith({
      meta: { told_duplicate_by_reason: { new: 1 } },
    });
  });

  it.each(["new", "NEW", " other ,New,", "unheard-of,new"])(
    "keeps `skipped` when the header names it as %j",
    (named) => {
      expect(firstStatus(request(IPHONE, named))).toBe("skipped");
      expect(annotate).not.toHaveBeenCalled();
    },
  );

  it.each(["", ",", "other", "newer", "new other"])(
    "tells `duplicate` when the header is %j",
    (named) => {
      expect(firstStatus(request(IPHONE, named))).toBe("duplicate");
    },
  );

  it.each([undefined, "Mozilla/5.0 (iPhone)", "HealthLog-Sync/1.0", "curl/8"])(
    "keeps `skipped` for the client %j",
    (userAgent) => {
      expect(firstStatus(request(userAgent))).toBe("skipped");
    },
  );

  it("keeps `skipped` for an entry the route holds back", () => {
    expect(firstStatus(request(IPHONE), () => false)).toBe("skipped");
    expect(annotate).not.toHaveBeenCalled();
  });
});

describe("skipsByReason()", () => {
  it("counts each reason", () => {
    expect(
      skipsByReason([{ reason: "a" }, { reason: "b" }, { reason: "a" }]),
    ).toEqual({ a: 2, b: 1 });
  });
});
