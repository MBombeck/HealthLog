import { describe, expect, it } from "vitest";

import { startedRunInterval } from "../refetch-interval";

const at = (polls: number, errors = 0) => ({
  dataUpdateCount: polls,
  errorUpdateCount: errors,
});
const run = { lastAttemptAt: "2026-12-30T10:00:00.000Z", polls: 2 };

describe("startedRunInterval", () => {
  it("asks for nothing before a run was started", () => {
    expect(startedRunInterval(null, run.lastAttemptAt, at(9))).toBe(false);
  });

  it("asks until the run stamped its attempt", () => {
    expect(startedRunInterval(run, run.lastAttemptAt, at(3))).toBe(3000);
    expect(startedRunInterval(run, "2026-12-30T11:00:00.000Z", at(4))).toBe(
      false,
    );
  });

  it("follows the first run of a source that never ran", () => {
    const first = { lastAttemptAt: null, polls: 1 };
    expect(startedRunInterval(first, null, at(2))).toBe(3000);
    expect(startedRunInterval(first, run.lastAttemptAt, at(3))).toBe(false);
  });

  it("gives up on a run no worker picks up, failed fetches included", () => {
    expect(startedRunInterval(run, run.lastAttemptAt, at(61, 40))).toBe(3000);
    expect(startedRunInterval(run, run.lastAttemptAt, at(62, 40))).toBe(false);
  });
});
