/* eslint-disable @typescript-eslint/no-explicit-any -- FHIR JSON read back in assertions */
/**
 * SMART Health Cards (#1437) against the real database and through the real
 * API kit.
 *
 * Pinned here, read back from the stored rows and the served key set:
 *   - the owner issues a card over their own lab result and vaccination; it
 *     verifies against `/.well-known/jwks.json`, names the configured https
 *     origin as `iss`, and carries the rows it was asked for;
 *   - the key set is served cross-origin (`Access-Control-Allow-Origin: *`)
 *     and holds public members only;
 *   - the signing key is created once, sealed at rest, reused by the next
 *     card, and rotated after a year: the old public key stays published,
 *     its private half is destroyed, and a card it signed still verifies;
 *   - another account's id, a record with no name, and an instance without an
 *     https origin are refused, and nothing is audited for them;
 *   - a delegate inside the owner's record is refused;
 *   - twenty cards an hour, then 429;
 *   - every issue is audited with counts and the key id, never the card.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inflateRawSync } from "node:zlib";

import type { User } from "@/generated/prisma/client";
import {
  GET as statusRoute,
  POST as issueRoute,
} from "@/app/api/health-cards/route";
import { GET as jwksRoute } from "@/app/.well-known/jwks.json/route";
import { verifyHealthCardJws } from "@/lib/health-cards/jws";
import {
  invalidateJwksCache,
  SIGNING_KEY_MAX_AGE_MS,
  type HealthCardPublicJwk,
} from "@/lib/health-cards/signing-key";
import { decryptBytes } from "@/lib/crypto";
import { HEALTH_CARD_SIGNING_KEY_AAD } from "@/lib/crypto/encrypted-columns";

import { callRoute, type RouteAuth } from "../../kit/call-route";
import { makeSession, makeUser } from "../../kit/factories";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "../setup";

const prisma = getPrismaClient();
const ISS = "https://health.example.org";

beforeEach(async () => {
  await truncateAllTables(prisma);
  invalidateJwksCache();
  vi.stubEnv("APP_URL", `${ISS}/`);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

interface Issued {
  jws: string;
  qr: string[];
  issuer: string;
}

async function owner(): Promise<User> {
  return makeUser({ fullName: "Erika Musterfrau" });
}

async function rows(user: User) {
  const lab = await prisma.labResult.create({
    data: {
      userId: user.id,
      analyte: "LDL",
      value: 130,
      unit: "mg/dL",
      takenAt: new Date("2025-11-02T08:30:00Z"),
    },
  });
  const dose = await prisma.vaccinationRecord.create({
    data: {
      userId: user.id,
      occurredAt: new Date("2025-10-01T12:00:00Z"),
      antigenSlug: "tdap",
      lotNumber: "AB123",
    },
  });
  return { lab, dose };
}

function issue(
  auth: RouteAuth,
  body: { labResultIds?: string[]; vaccinationIds?: string[] },
) {
  return callRoute<Issued>(issueRoute, {
    method: "POST",
    route: "/api/health-cards",
    body,
    auth,
  });
}

async function jwks(): Promise<{
  res: Response;
  keys: HealthCardPublicJwk[];
}> {
  invalidateJwksCache();
  const res = await jwksRoute();
  const body = (await res.clone().json()) as { keys: HealthCardPublicJwk[] };
  return { res, keys: body.keys };
}

function payloadOf(jws: string): any {
  return JSON.parse(
    inflateRawSync(Buffer.from(jws.split(".")[1], "base64url")).toString(),
  );
}

describe("issuing a card", () => {
  it("signs the owner's rows and verifies against the served key set", async () => {
    const user = await owner();
    const { lab, dose } = await rows(user);
    const session = await makeSession(user);

    const res = await issue(session, {
      labResultIds: [lab.id],
      vaccinationIds: [dose.id],
    });

    expect(res.status).toBe(201);
    expect(res.data.issuer).toBe(ISS);
    expect(res.data.qr).toHaveLength(1);
    expect(res.data.qr[0]).toMatch(/^shc:\/\d+$/);
    const { res: served, keys } = await jwks();
    expect(served.headers.get("access-control-allow-origin")).toBe("*");
    expect(keys).toHaveLength(1);
    for (const key of keys) {
      expect(Object.keys(key).sort()).toEqual(
        ["alg", "crv", "kid", "kty", "use", "x", "y"].sort(),
      );
    }
    const verified = verifyHealthCardJws(res.data.jws, keys);
    expect(verified).not.toBeNull();
    const payload = verified!.payload as any;
    expect(payload.iss).toBe(ISS);
    const resources = payload.vc.credentialSubject.fhirBundle.entry.map(
      (e: any) => e.resource,
    );
    expect(resources.map((r: any) => r.resourceType)).toEqual([
      "Patient",
      "Immunization",
      "Observation",
    ]);
    expect(resources[0].name).toEqual([
      { family: "Musterfrau", given: ["Erika"] },
    ]);
    expect(resources[1].lotNumber).toBe("AB123");
    expect(resources[2].valueQuantity.value).toBe(130);
  });

  it("creates one sealed key and reuses it", async () => {
    const user = await owner();
    const { lab } = await rows(user);
    const session = await makeSession(user);

    const first = await issue(session, { labResultIds: [lab.id] });
    const second = await issue(session, { labResultIds: [lab.id] });

    const stored = await prisma.healthCardSigningKey.findMany();
    expect(stored).toHaveLength(1);
    const sealed = Buffer.from(stored[0].privateKeyEncrypted!);
    // Not PKCS#8 in the clear, and it opens only under its own label.
    expect(
      sealed.includes(Buffer.from([0x30, 0x81, 0x87, 0x02, 0x01, 0x00])),
    ).toBe(false);
    expect(() => decryptBytes(sealed)).toThrow();
    expect(
      decryptBytes(sealed, HEALTH_CARD_SIGNING_KEY_AAD).length,
    ).toBeGreaterThan(60);
    const kid = (jws: string) =>
      JSON.parse(Buffer.from(jws.split(".")[0], "base64url").toString()).kid;
    expect(kid(first.data.jws)).toBe(stored[0].kid);
    expect(kid(second.data.jws)).toBe(stored[0].kid);
  });

  it("rotates a year-old key and keeps the old public key published", async () => {
    const user = await owner();
    const { lab } = await rows(user);
    const session = await makeSession(user);
    const old = await issue(session, { labResultIds: [lab.id] });
    await prisma.healthCardSigningKey.updateMany({
      data: { createdAt: new Date(Date.now() - SIGNING_KEY_MAX_AGE_MS - 1000) },
    });

    const fresh = await issue(session, { labResultIds: [lab.id] });

    const stored = await prisma.healthCardSigningKey.findMany({
      orderBy: { createdAt: "asc" },
    });
    expect(stored).toHaveLength(2);
    expect(stored[0].retiredAt).not.toBeNull();
    expect(stored[0].privateKeyEncrypted).toBeNull();
    expect(stored[1].retiredAt).toBeNull();
    const { keys } = await jwks();
    expect(keys.map((k) => k.kid).sort()).toEqual(
      stored.map((s) => s.kid).sort(),
    );
    expect(verifyHealthCardJws(old.data.jws, keys)).not.toBeNull();
    expect(verifyHealthCardJws(fresh.data.jws, keys)).not.toBeNull();
  });

  it("audits counts and the key id, never the card", async () => {
    const user = await owner();
    const { lab, dose } = await rows(user);
    const session = await makeSession(user);
    const res = await issue(session, {
      labResultIds: [lab.id],
      vaccinationIds: [dose.id],
    });

    const audit = await prisma.auditLog.findMany({
      where: { userId: user.id, action: "sharing.health_card.issued" },
    });
    expect(audit).toHaveLength(1);
    const details = JSON.parse(String(audit[0].details));
    expect(details).toMatchObject({ labResults: 1, vaccinations: 1 });
    expect(typeof details.kid).toBe("string");
    expect(String(audit[0].details)).not.toContain(res.data.jws.split(".")[2]);
  });
});

describe("refusals", () => {
  it("refuses another account's row as not found", async () => {
    const user = await owner();
    const other = await owner();
    const { lab } = await rows(other);
    const res = await issue(await makeSession(user), {
      labResultIds: [lab.id],
    });
    expect(res.status).toBe(404);
    expect(res.meta?.errorCode).toBe("health-card.item-not-found");
    expect(
      await prisma.auditLog.count({
        where: { action: "sharing.health_card.issued" },
      }),
    ).toBe(0);
  });

  it("refuses a vaccination no card can name, and signs no smaller card", async () => {
    const user = await owner();
    const { dose } = await rows(user);
    const session = await makeSession(user);
    for (const data of [
      { antigenSlug: "diphtheria" },
      { antigenSlug: "tdap-ipv" },
      { antigenSlug: "hepa-typhoid" },
      { vaccineName: "From the old card" },
    ]) {
      const uncoded = await prisma.vaccinationRecord.create({
        data: {
          userId: user.id,
          occurredAt: new Date("2025-10-01T12:00:00Z"),
          ...data,
        },
      });
      const res = await issue(session, {
        vaccinationIds: [dose.id, uncoded.id],
      });
      expect(res.status).toBe(422);
      expect(JSON.stringify(res.body)).toContain("health-card.vaccine-uncoded");
    }
  });

  it("refuses a record without a name", async () => {
    const user = await makeUser();
    await prisma.user.update({
      where: { id: user.id },
      data: { fullName: null, displayName: null },
    });
    const { lab } = await rows(user);
    const res = await issue(await makeSession(user), {
      labResultIds: [lab.id],
    });
    expect(res.status).toBe(409);
    expect(res.meta?.errorCode).toBe("health-card.name-missing");
  });

  it("refuses an instance without an https origin", async () => {
    vi.stubEnv("APP_URL", "http://192.168.1.20:3000");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    const user = await owner();
    const { lab } = await rows(user);
    const session = await makeSession(user);
    const res = await issue(session, { labResultIds: [lab.id] });
    expect(res.status).toBe(409);
    expect(res.meta?.errorCode).toBe("health-card.issuer-unavailable");
    const status = await callRoute<{ issuer: string | null; refusal: string }>(
      statusRoute,
      { method: "GET", route: "/api/health-cards", auth: session },
    );
    expect(status.data).toEqual({ issuer: null, refusal: "not_https" });
    expect(await prisma.healthCardSigningKey.count()).toBe(0);
  });

  it("refuses an empty selection and more than thirty items", async () => {
    const user = await owner();
    const session = await makeSession(user);
    expect((await issue(session, {})).status).toBe(422);
    const many = Array.from({ length: 31 }, (_, i) => `id${i}`);
    expect((await issue(session, { labResultIds: many })).status).toBe(422);
  });

  it("refuses a delegate inside the owner's record", async () => {
    const user = await owner();
    const delegate = await makeUser();
    const { lab } = await rows(user);
    await prisma.accountGrant.create({
      data: {
        grantorId: user.id,
        granteeId: delegate.id,
        access: "MANAGE",
        acceptedAt: new Date(),
      },
    });
    const session = await makeSession(delegate);
    await switchSessionTo(session.sessionId, user.id);
    const res = await issue(session, { labResultIds: [lab.id] });
    expect(res.status).toBe(403);
    expect(await prisma.healthCardSigningKey.count()).toBe(0);
  });

  it("allows twenty cards an hour, then answers 429", async () => {
    const user = await owner();
    const { dose } = await rows(user);
    const session = await makeSession(user);
    for (let i = 0; i < 20; i++) {
      expect((await issue(session, { vaccinationIds: [dose.id] })).status).toBe(
        201,
      );
    }
    const res = await issue(session, { vaccinationIds: [dose.id] });
    expect(res.status).toBe(429);
    expect(res.meta?.errorCode).toBe("health-card.rate-limited");
  });
});

describe("payload", () => {
  it("decodes from the QR string to the same JWS the file carries", async () => {
    const user = await owner();
    const { dose } = await rows(user);
    const res = await issue(await makeSession(user), {
      vaccinationIds: [dose.id],
    });
    const digits = res.data.qr[0].slice("shc:/".length);
    let jws = "";
    for (let i = 0; i < digits.length; i += 2) {
      jws += String.fromCharCode(Number(digits.slice(i, i + 2)) + 45);
    }
    expect(jws).toBe(res.data.jws);
    expect(payloadOf(jws).vc.type).toEqual([
      "https://smarthealth.cards#health-card",
      "https://smarthealth.cards#immunization",
    ]);
  });
});
