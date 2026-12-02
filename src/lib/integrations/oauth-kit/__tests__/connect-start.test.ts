/**
 * Starting a connect never throws: every way it can fail comes back as a
 * typed reason the connect route turns into a message. A self-hoster whose
 * public URL the redirect check refused used to get a bare 500 from
 * `GET /api/google-health/connect`, because the consent URL was built outside
 * the one try/catch the start had, which covered only the state write.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  create: vi.fn(async () => ({})),
  creds: vi.fn(),
  setError: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: { googleHealthOAuthState: { create: m.create } },
}));
vi.mock("@/lib/google-health/credentials", () => ({
  getUserGoogleHealthCredentials: m.creds,
}));
vi.mock("@/lib/logging/context", () => ({
  getEvent: () => ({ setError: m.setError }),
}));

import { recordHasClientApp, startOAuthConnect } from "../connect-start";

const APP = "https://health.example.test";
const CREDS = { clientId: "client-id", clientSecret: "client-secret" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("GOOGLE_HEALTH_REDIRECT_URI", "");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP);
  m.creds.mockResolvedValue(CREDS);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("startOAuthConnect for Google Health", () => {
  it("builds the Google consent URL with PKCE and stores the state", async () => {
    const started = await startOAuthConnect("google-health", "u-1");
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const url = new URL(started.authorizationUrl);
    expect(url.origin).toBe("https://accounts.google.com");
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${APP}/api/google-health/callback`,
    );
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe(started.cookie.value);
    expect(m.create).toHaveBeenCalledTimes(1);
  });

  it("accepts a public URL with a trailing slash", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", `${APP}/`);
    const started = await startOAuthConnect("google-health", "u-1");
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(
      new URL(started.authorizationUrl).searchParams.get("redirect_uri"),
    ).toBe(`${APP}/api/google-health/callback`);
  });

  it("reports nocreds when no app is stored", async () => {
    m.creds.mockResolvedValue(null);
    await expect(startOAuthConnect("google-health", "u-1")).resolves.toEqual({
      ok: false,
      reason: "nocreds",
    });
  });

  it("reports credentials when the stored app cannot be decrypted", async () => {
    m.creds.mockRejectedValue(new Error("Unsupported state or unable to auth"));
    await expect(startOAuthConnect("google-health", "u-1")).resolves.toEqual({
      ok: false,
      reason: "credentials",
    });
    expect(m.create).not.toHaveBeenCalled();
    expect(m.setError).toHaveBeenCalledTimes(1);
  });

  it("reports redirect_uri when no public URL is configured, without a state row", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    await expect(startOAuthConnect("google-health", "u-1")).resolves.toEqual({
      ok: false,
      reason: "redirect_uri",
    });
    expect(m.create).not.toHaveBeenCalled();
  });

  it("reports redirect_uri when the explicit URI is on another origin", async () => {
    vi.stubEnv(
      "GOOGLE_HEALTH_REDIRECT_URI",
      "https://elsewhere.example.test/api/google-health/callback",
    );
    await expect(startOAuthConnect("google-health", "u-1")).resolves.toEqual({
      ok: false,
      reason: "redirect_uri",
    });
  });

  it("reports redirect_https for plain http on a LAN address", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://192.168.1.20:3000");
    await expect(startOAuthConnect("google-health", "u-1")).resolves.toEqual({
      ok: false,
      reason: "redirect_https",
    });
    expect(m.create).not.toHaveBeenCalled();
  });

  it("reports connect when the state row cannot be stored", async () => {
    m.create.mockRejectedValueOnce(new Error("relation does not exist"));
    await expect(startOAuthConnect("google-health", "u-1")).resolves.toEqual({
      ok: false,
      reason: "connect",
    });
  });
});

describe("recordHasClientApp", () => {
  it("counts a stored but unreadable app as present", async () => {
    m.creds.mockRejectedValue(new Error("unknown key id"));
    await expect(recordHasClientApp("google-health", "u-1")).resolves.toBe(
      true,
    );
  });
});
