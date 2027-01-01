import { describe, expect, it } from "vitest";

import { releaseNotesUrl } from "../release-notes-url";

const REPO = "https://github.com/MBombeck/HealthLog";

describe("releaseNotesUrl", () => {
  it("leads a release to its own page, with or without the leading v", () => {
    const url = `${REPO}/releases/tag/v1.50.3`;
    expect(releaseNotesUrl("1.50.3", "abc1234", "release")).toBe(url);
    expect(releaseNotesUrl("v1.50.3", "abc1234", "release")).toBe(url);
  });

  it("leads a nightly or edge build to the changelog at its own commit", () => {
    const url = `${REPO}/blob/abc1234/CHANGELOG.md#unreleased`;
    expect(releaseNotesUrl("1.50.3", "abc1234", "nightly")).toBe(url);
    expect(releaseNotesUrl("1.50.3", "abc1234", "edge")).toBe(url);
  });

  it("leads nowhere from a build that names no published version", () => {
    expect(releaseNotesUrl("1.50.3", null, "development")).toBeNull();
    expect(releaseNotesUrl("dev", "abc1234", "release")).toBeNull();
    expect(releaseNotesUrl("1.50.3", "unknown", "nightly")).toBeNull();
  });
});
