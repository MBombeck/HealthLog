import { describe, expect, it } from "vitest";

import { archivesByDelete } from "../archive-for-older-app";

const app = (version: string) => `HealthLog-iOS/${version} (dev.healthlog.app)`;

describe("archivesByDelete", () => {
  it.each([
    app("1.0.3"),
    app("1.7"),
    app("1.7.3"),
    // No version to judge by: archiving can be undone, deleting cannot.
    app("0.0.0"),
    app("unknown"),
    app("1.8.0-beta"),
    app(""),
    "HealthLog-iOS",
  ])("is an archive from %s", (agent) => {
    expect(archivesByDelete(agent)).toBe(true);
  });

  it.each([
    app("1.7.4"),
    app("1.8"),
    app("1.10.0"),
    app("2.0.0"),
    "HealthLog-iOS-Settings/1",
    "HealthLog-iOS-Onboarding/1",
    "HealthLog-Android/1.7.0 (dev.healthlog.app)",
    "Mozilla/5.0 (iPhone) HealthLog-iOS/1.7.3",
    "curl/8.9.1",
    "",
    null,
  ])("is a delete from %s", (agent) => {
    expect(archivesByDelete(agent)).toBe(false);
  });
});
