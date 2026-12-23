import { describe, expect, it } from "vitest";

import { paperlessFile } from "../paperless-file";

const DOC = {
  original_file_name: "scan.jpg",
  archived_file_name: "2025-03-04 Scan.pdf",
};

describe("paperlessFile", () => {
  it("takes the archived PDF/A by default when Paperless has one", () => {
    expect(paperlessFile("7", DOC)).toEqual({
      path: "/api/documents/7/download/",
      version: "archived",
      fellBack: false,
      filename: "scan.pdf",
    });
  });

  it("falls back to the original, and says so, when there is no archive", () => {
    for (const archived of [null, undefined, ""]) {
      expect(
        paperlessFile("7", { ...DOC, archived_file_name: archived }),
      ).toEqual({
        path: "/api/documents/7/download/?original=true",
        version: "original",
        fellBack: true,
        filename: "scan.jpg",
      });
    }
  });

  it("takes the original when asked, without calling it a fallback", () => {
    expect(paperlessFile("7", DOC, "original")).toEqual({
      path: "/api/documents/7/download/?original=true",
      version: "original",
      fellBack: false,
      filename: "scan.jpg",
    });
  });

  it("names the archived file by Paperless's name when the original has none", () => {
    expect(
      paperlessFile("7", { archived_file_name: "2025-03-04 Scan.pdf" })
        .filename,
    ).toBe("2025-03-04 Scan.pdf");
  });
});
