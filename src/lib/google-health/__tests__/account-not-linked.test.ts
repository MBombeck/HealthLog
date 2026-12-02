import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));
vi.mock("@/lib/safe-fetch", () => ({ safeFetch: fetchMock }));

import {
  fetchHealthUserId,
  fetchProfile,
  GoogleHealthAccountNotLinkedError,
  isGoogleHealthAccountNotLinked,
} from "../client";
import { GoogleHealthApiError } from "../response-classifier";

// The body Google documents for an account without a Google Health profile
// (developers.google.com/health/troubleshooting).
const NOT_LINKED_BODY = {
  error: {
    code: 400,
    message: "The account is not linked to Google Health.",
    status: "FAILED_PRECONDITION",
    details: [
      {
        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
        reason: "ACCOUNT_NOT_LINKED",
        domain: "health.googleapis.com",
        metadata: { redirect_uri: "https://fitbit.google.com/auth/signup" },
      },
    ],
  },
};

function respond(status: number, body: unknown) {
  fetchMock.mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status }),
  );
}

beforeEach(() => fetchMock.mockReset());

describe("isGoogleHealthAccountNotLinked", () => {
  it("recognises the documented 400 with the ACCOUNT_NOT_LINKED reason", () => {
    expect(isGoogleHealthAccountNotLinked(400, NOT_LINKED_BODY)).toBe(true);
  });

  it("does not match another status, another reason, or no envelope", () => {
    expect(isGoogleHealthAccountNotLinked(403, NOT_LINKED_BODY)).toBe(false);
    expect(
      isGoogleHealthAccountNotLinked(400, {
        error: {
          status: "FAILED_PRECONDITION",
          details: [{ reason: "SOMETHING_ELSE" }],
        },
      }),
    ).toBe(false);
    expect(
      isGoogleHealthAccountNotLinked(400, {
        error: { status: "INVALID_ARGUMENT" },
      }),
    ).toBe(false);
    expect(isGoogleHealthAccountNotLinked(400, null)).toBe(false);
  });
});

describe("fetchProfile", () => {
  it("throws the not-linked error for ACCOUNT_NOT_LINKED", async () => {
    respond(400, NOT_LINKED_BODY);
    const err = await fetchProfile("at").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoogleHealthAccountNotLinkedError);
    expect(err).toBeInstanceOf(GoogleHealthApiError);
  });

  it("throws the plain API error for any other 400", async () => {
    respond(400, { error: { status: "INVALID_ARGUMENT", message: "bad" } });
    const err = await fetchProfile("at").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GoogleHealthApiError);
    expect(err).not.toBeInstanceOf(GoogleHealthAccountNotLinkedError);
  });
});

describe("fetchHealthUserId", () => {
  it("throws for ACCOUNT_NOT_LINKED instead of answering an unknown id", async () => {
    respond(400, NOT_LINKED_BODY);
    await expect(fetchHealthUserId("at")).rejects.toBeInstanceOf(
      GoogleHealthAccountNotLinkedError,
    );
  });

  it("still answers null for any other failure", async () => {
    respond(500, {});
    await expect(fetchHealthUserId("at")).resolves.toBeNull();
    fetchMock.mockRejectedValueOnce(new Error("network"));
    await expect(fetchHealthUserId("at")).resolves.toBeNull();
  });
});
