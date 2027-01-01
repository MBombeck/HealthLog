import { afterEach, describe, expect, it } from "vitest";

import { sparkyfitnessConnectSchema } from "@/lib/validations/sparkyfitness";
import {
  configuredSparkyFitnessPrivateOrigins,
  evaluateSparkyFitnessUrl,
  SparkyFitnessOriginConfigError,
} from "../origin";

const ORIGINAL_ENV = process.env.SPARKYFITNESS_PRIVATE_ORIGINS;

afterEach(() => {
  if (ORIGINAL_ENV === undefined) {
    delete process.env.SPARKYFITNESS_PRIVATE_ORIGINS;
  } else {
    process.env.SPARKYFITNESS_PRIVATE_ORIGINS = ORIGINAL_ENV;
  }
});

describe("SparkyFitness origin policy", () => {
  it("allows public HTTPS origins and preserves reverse-proxy sub-paths", () => {
    const empty = new Set<string>();
    expect(
      evaluateSparkyFitnessUrl("https://sparky.example.com/", empty),
    ).toEqual({
      allowed: true,
      baseUrl: "https://sparky.example.com",
      origin: "https://sparky.example.com",
      privateOriginApproved: false,
      reasonCode: null,
    });

    expect(
      evaluateSparkyFitnessUrl("https://sparky.example.com/fitness///", empty),
    ).toEqual({
      allowed: true,
      baseUrl: "https://sparky.example.com/fitness",
      origin: "https://sparky.example.com",
      privateOriginApproved: false,
      reasonCode: null,
    });
  });

  it("refuses a public address over plain http, where the key would travel in the clear", () => {
    expect(
      evaluateSparkyFitnessUrl("http://sparky.example.com", new Set()),
    ).toMatchObject({
      allowed: false,
      baseUrl: null,
      reasonCode: "https_required",
    });
  });

  it("refuses unapproved private, loopback, and local origins", () => {
    const empty = new Set<string>();
    for (const url of [
      "http://127.0.0.1:8080",
      "http://localhost:8080",
      "http://10.0.0.15:8080",
      "http://192.168.1.50:3000",
      "https://sparky.local",
      "https://sparky.internal",
      "http://[::1]:8080",
    ]) {
      const verdict = evaluateSparkyFitnessUrl(url, empty);
      expect(verdict.allowed, url).toBe(false);
      expect(verdict.privateOriginApproved, url).toBe(false);
      expect(verdict.reasonCode, url).toBe("private_origin_not_approved");
    }
  });

  it("allows an exact operator-approved private origin and preserves its sub-path", () => {
    process.env.SPARKYFITNESS_PRIVATE_ORIGINS =
      "http://10.20.30.40:8080, https://sparky.home.arpa:443";
    const approved = configuredSparkyFitnessPrivateOrigins();

    expect(
      evaluateSparkyFitnessUrl("http://10.20.30.40:8080/api-proxy/", approved),
    ).toEqual({
      allowed: true,
      baseUrl: "http://10.20.30.40:8080/api-proxy",
      origin: "http://10.20.30.40:8080",
      privateOriginApproved: true,
      reasonCode: null,
    });

    expect(
      evaluateSparkyFitnessUrl("https://sparky.home.arpa", approved),
    ).toEqual({
      allowed: true,
      baseUrl: "https://sparky.home.arpa",
      origin: "https://sparky.home.arpa",
      privateOriginApproved: true,
      reasonCode: null,
    });
  });

  it("does not widen an approved private origin to different scheme, port, or subdomain", () => {
    process.env.SPARKYFITNESS_PRIVATE_ORIGINS = "https://sparky.home.arpa:443";
    const approved = configuredSparkyFitnessPrivateOrigins();

    for (const url of [
      "http://sparky.home.arpa:443",
      "https://sparky.home.arpa:8443",
      "https://sub.sparky.home.arpa",
    ]) {
      const verdict = evaluateSparkyFitnessUrl(url, approved);
      expect(verdict.allowed, url).toBe(false);
      expect(verdict.reasonCode, url).toBe("private_origin_not_approved");
    }
  });

  it("never grants link-local, metadata, or unspecified addresses", () => {
    const empty = new Set<string>();
    for (const url of [
      "http://169.254.169.254",
      "http://0.0.0.0:8080",
      "http://[fe80::1]:8080",
    ]) {
      const verdict = evaluateSparkyFitnessUrl(url, empty);
      expect(verdict.allowed, url).toBe(false);
      expect(verdict.reasonCode, url).toBe("private_origin_not_grantable");
    }

    process.env.SPARKYFITNESS_PRIVATE_ORIGINS = "http://169.254.169.254";
    expect(() => configuredSparkyFitnessPrivateOrigins()).toThrow(
      SparkyFitnessOriginConfigError,
    );
  });

  it("refuses URLs carrying embedded credentials, queries, or fragments", () => {
    const empty = new Set<string>();
    for (const url of [
      "https://user:pass@sparky.example.com",
      "https://sparky.example.com?api_key=secret",
      "https://sparky.example.com#frag",
      "ftp://sparky.example.com",
      "not-a-url",
    ]) {
      const verdict = evaluateSparkyFitnessUrl(url, empty);
      expect(verdict.allowed, url).toBe(false);
      expect(verdict.reasonCode, url).toBe("invalid_origin");
    }
  });

  it("throws SparkyFitnessOriginConfigError on malformed SPARKYFITNESS_PRIVATE_ORIGINS", () => {
    process.env.SPARKYFITNESS_PRIVATE_ORIGINS = "https://sparky.internal/path";
    expect(() => configuredSparkyFitnessPrivateOrigins()).toThrow(
      SparkyFitnessOriginConfigError,
    );
  });

  it("validates and trims connect schema inputs", () => {
    const ok = sparkyfitnessConnectSchema.safeParse({
      url: "  https://sparky.example.com  ",
      apiKey: "  sf-read-only-key  ",
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data).toEqual({
        url: "https://sparky.example.com",
        apiKey: "sf-read-only-key",
      });
    }

    expect(
      sparkyfitnessConnectSchema.safeParse({
        url: "https://sparky.example.com",
        apiKey: "   ",
      }).success,
    ).toBe(false);

    expect(
      sparkyfitnessConnectSchema.safeParse({
        url: "ftp://sparky.example.com",
        apiKey: "key",
      }).success,
    ).toBe(false);
  });
});
