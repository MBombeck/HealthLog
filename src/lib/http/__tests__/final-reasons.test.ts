import { describe, expect, it } from "vitest";

import { answerFor, batchCaller, refusalFigures } from "../final-reasons";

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
  answerFor(batchCaller(req, ["new"], mayTell), answer).entries[0]?.status;

describe("answerFor()", () => {
  it("tells an iPhone app `duplicate` for a reason it does not name", () => {
    expect(answerFor(batchCaller(request(IPHONE), ["new"]), answer)).toEqual({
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
  });

  it.each(["new", "NEW", " other ,New,", "unheard-of,new"])(
    "keeps `skipped` when the header names it as %j",
    (named) => {
      expect(firstStatus(request(IPHONE, named))).toBe("skipped");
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
  });
});

describe("refusalFigures()", () => {
  const skipped = [
    { index: 0, reason: "unwritable" },
    { index: 1, reason: "unwritable" },
    { index: 2, reason: "old" },
  ];

  it("counts the refused entries, and those told as `duplicate`", () => {
    const caller = batchCaller(
      request(IPHONE),
      ["unwritable"],
      (index) => index === 0,
    );
    expect(refusalFigures(caller, skipped)).toEqual({
      unwritable: 2,
      client_build: "ios/1.8.0",
      told_duplicate: 1,
    });
  });

  it("counts them without a client, for an import on the server", () => {
    expect(refusalFigures(undefined, skipped)).toEqual({
      unwritable: 2,
      client_build: null,
      told_duplicate: 0,
    });
  });

  it("says nothing when no entry was refused", () => {
    const caller = batchCaller(request(IPHONE), ["unwritable"]);
    expect(refusalFigures(caller, skipped.slice(2))).toEqual({});
  });
});
