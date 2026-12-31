import { afterEach, describe, expect, it, vi } from "vitest";

import { isDemoMode } from "../demo-mode";
import { envFlag, envNumber, envOr, envValue } from "../env";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("env helper: compose passes an unset variable as the empty string", () => {
  it("treats empty and whitespace as unset", () => {
    vi.stubEnv("HL_TEST_VAR", "");
    expect(envValue("HL_TEST_VAR")).toBeUndefined();
    expect(envOr("HL_TEST_VAR", "fallback")).toBe("fallback");
    vi.stubEnv("HL_TEST_VAR", "   ");
    expect(envOr("HL_TEST_VAR", "fallback")).toBe("fallback");
  });

  it("returns a set value trimmed", () => {
    vi.stubEnv("HL_TEST_VAR", "  https://example.test  ");
    expect(envValue("HL_TEST_VAR")).toBe("https://example.test");
    expect(envOr("HL_TEST_VAR", "fallback")).toBe("https://example.test");
  });

  it("falls back when the variable is absent", () => {
    delete process.env.HL_TEST_ABSENT;
    expect(envOr("HL_TEST_ABSENT", "fallback")).toBe("fallback");
  });

  it("reads switches as 1, true, yes or on in any case", () => {
    for (const on of [
      "1",
      "true",
      "TRUE",
      "yes",
      "Yes",
      "on",
      " true ",
      "enabled",
    ]) {
      vi.stubEnv("HL_TEST_FLAG", on);
      expect(envFlag("HL_TEST_FLAG"), on).toBe(true);
    }
    for (const off of ["", "0", "false", "no", "off", "2", "disabled"]) {
      vi.stubEnv("HL_TEST_FLAG", off);
      expect(envFlag("HL_TEST_FLAG"), off).toBe(false);
    }
  });

  it("reads False, 0, no and off as off for a switch that is on by default", () => {
    for (const off of ["false", "False", "0", "no", "off", " OFF "]) {
      vi.stubEnv("HL_TEST_FLAG", off);
      expect(envFlag("HL_TEST_FLAG", { unset: true }), off).toBe(false);
    }
    vi.stubEnv("HL_TEST_FLAG", "");
    expect(envFlag("HL_TEST_FLAG", { unset: true })).toBe(true);
  });

  it("takes the named side for an unreadable switch and says so once", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("HL_TEST_UNREADABLE", "flase");
    const read = () =>
      envFlag("HL_TEST_UNREADABLE", { unset: true, unreadable: false });
    expect(read()).toBe(false);
    expect(read()).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("HL_TEST_UNREADABLE");
    // The value may be a secret in the wrong line.
    expect(warn.mock.calls[0][0]).not.toContain("flase");
    warn.mockRestore();
  });
});

it("turns the demo on for the one exact word only: a demo's data is rewritten", () => {
  vi.stubEnv("DEMO_MODE", "true");
  expect(isDemoMode()).toBe(true);
  for (const other of ["", "1", "yes", "on", "TRUE", "false"]) {
    vi.stubEnv("DEMO_MODE", other);
    expect(isDemoMode(), other).toBe(false);
  }
});

describe("numbers from the environment", () => {
  const read = (
    raw: string,
    options: Partial<Parameters<typeof envNumber<number>>[1]> = {},
  ) =>
    envNumber("HL_TEST_NUMBER", {
      fallback: 7,
      env: { HL_TEST_NUMBER: raw },
      ...options,
    });

  it("converts a named unit of time and never reads a number out of a text", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(read("60s", { unit: "ms" })).toBe(60_000);
    expect(read("2 min", { unit: "ms" })).toBe(120_000);
    expect(read("60000", { unit: "ms" })).toBe(60_000);
    expect(read("90 days", { unit: "d" })).toBe(90);
    expect(read("48h", { unit: "d" })).toBe(2);
    for (const raw of ["12 months", "5 years", "60s!", "1e3", "0x10", "1,5"]) {
      expect(read(raw, { unit: "d" }), raw).toBe(7);
      expect(read(raw, { unit: "d", unreadable: 99 }), raw).toBe(99);
    }
    // Not whole, and a unit where none belongs.
    expect(read("36h", { unit: "d" })).toBe(7);
    expect(read("60s")).toBe(7);
    vi.restoreAllMocks();
  });

  it("holds the bounds, by the default or by the nearer one", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(read("", { min: 1 })).toBe(7);
    expect(read("0", { min: 1 })).toBe(7);
    expect(read("-5", { min: 1, clamp: true })).toBe(1);
    expect(read("5000", { max: 1000, clamp: true })).toBe(1000);
    expect(read("0.25", { fraction: true })).toBe(0.25);
    expect(read("0.25")).toBe(7);
    vi.restoreAllMocks();
  });
});
