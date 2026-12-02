import { describe, expect, it } from "vitest";
import { sleepSessionMarkOf } from "../session-mark";

describe("sleepSessionMarkOf", () => {
  it("names a WHOOP sleep and a WHOOP nap by the sleep id", () => {
    expect(sleepSessionMarkOf("WHOOP", "abc:seg:sleep_core")).toEqual({
      key: "WHOOP:abc",
      nap: false,
    });
    expect(sleepSessionMarkOf("WHOOP", "abc:sleep_in_bed")).toEqual({
      key: "WHOOP:abc",
      nap: false,
    });
    expect(sleepSessionMarkOf("WHOOP", "abc:nap:seg:sleep_rem")).toEqual({
      key: "WHOOP:abc",
      nap: true,
    });
    expect(sleepSessionMarkOf("WHOOP", "abc:nap:sleep_in_bed")).toEqual({
      key: "WHOOP:abc",
      nap: true,
    });
    // A legacy indexed segment id keeps its record.
    expect(sleepSessionMarkOf("WHOOP", "abc:seg:sleep_core:1")?.key).toBe(
      "WHOOP:abc",
    );
  });

  it("leaves every other row unmarked", () => {
    expect(sleepSessionMarkOf("WHOOP", "abc:sleep_perf")).toBeNull();
    expect(sleepSessionMarkOf("WHOOP", null)).toBeNull();
    expect(sleepSessionMarkOf("APPLE_HEALTH", "abc:seg:sleep_core")).toBeNull();
    expect(sleepSessionMarkOf(null, "abc:seg:sleep_core")).toBeNull();
  });
});
