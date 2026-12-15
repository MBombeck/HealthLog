/**
 * The add-doctor suggestions, against real Postgres: the record's own
 * practices and specialties, folded across case and spacing, with the address
 * and phone decrypted from the newest entry that has them, and nothing from
 * another account or a deleted entry. The practices of a record shared with
 * the caller for reading join after the caller's own, and only while the share
 * is live, reaches the address book, and the caller is on their own record.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { GET as listSuggestions } from "@/app/api/practitioners/suggestions/route";
import { encryptNote } from "@/lib/crypto/note-cipher";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

const OWNER_ID = "practitioner-suggest-owner";

function daysFromNow(days: number): Date {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

async function seedSession() {
  const prisma = getPrismaClient();
  await prisma.user.create({
    data: {
      id: OWNER_ID,
      username: "practitioner-suggest-owner",
      email: "practitioner-suggest-owner@example.test",
      timezone: "Europe/Berlin",
    },
  });
  const session = await prisma.session.create({
    data: {
      userId: OWNER_ID,
      expiresAt: daysFromNow(7),
      mfaVerifiedAt: new Date(),
    },
  });
  cookieJar.set("healthlog_session", session.id);
}

const OTHER_ID = "practitioner-suggest-other";

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
  await seedSession();
});

describe("GET /api/practitioners/suggestions", () => {
  it("folds the record's own practices and specialties", async () => {
    const prisma = getPrismaClient();
    await prisma.user.create({
      data: {
        id: OTHER_ID,
        username: "practitioner-suggest-other",
        email: "practitioner-suggest-other@example.test",
        timezone: "Europe/Berlin",
      },
    });
    await prisma.practitioner.create({
      data: {
        userId: OWNER_ID,
        name: "Dr. Alt",
        practice: "Praxis am Park",
        specialty: "Kardiologie",
        locationEncrypted: encryptNote("Parkstraße 1"),
        phoneEncrypted: encryptNote("0234 1"),
        updatedAt: new Date("2026-01-01T00:00:00Z"),
      },
    });
    await prisma.practitioner.create({
      data: {
        userId: OWNER_ID,
        name: "Dr. Neu",
        practice: "praxis  am park",
        specialty: "kardiologie",
        updatedAt: new Date("2026-06-01T00:00:00Z"),
      },
    });
    // Saved under its name alone: a practice when it has an address, not
    // otherwise.
    await prisma.practitioner.create({
      data: {
        userId: OWNER_ID,
        name: "Impfzentrum Mitte",
        locationEncrypted: encryptNote("Mittelweg 5"),
        updatedAt: new Date("2025-06-01T00:00:00Z"),
      },
    });
    await prisma.practitioner.create({
      data: {
        userId: OWNER_ID,
        name: "Dr. Ohne Adresse",
        phoneEncrypted: encryptNote("0234 3"),
      },
    });
    await prisma.practitioner.create({
      data: {
        userId: OWNER_ID,
        name: "Dr. Weg",
        practice: "Gelöschte Praxis",
        specialty: "Dermatologie",
        deletedAt: new Date(),
      },
    });
    await prisma.practitioner.create({
      data: {
        userId: OTHER_ID,
        name: "Dr. Fremd",
        practice: "Fremde Praxis",
        specialty: "Neurologie",
        phoneEncrypted: encryptNote("0234 9"),
      },
    });

    const res = await listSuggestions();
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as {
      data: {
        practices: {
          practice: string;
          location: string | null;
          phone: string | null;
        }[];
        specialties: string[];
      };
    };

    // One practice, spelled as its newest entry has it, with the address and
    // phone of the older entry because the newest has none.
    expect(data.practices).toEqual([
      {
        practice: "praxis  am park",
        location: "Parkstraße 1",
        phone: "0234 1",
      },
      { practice: "Impfzentrum Mitte", location: "Mittelweg 5", phone: null },
    ]);
    expect(data.specialties).toEqual(["kardiologie"]);
  });
});

describe("GET /api/practitioners/suggestions over shared records", () => {
  type Suggestions = {
    practices: {
      practice: string;
      location: string | null;
      phone: string | null;
    }[];
    specialties: string[];
  };

  let counter = 0;

  /** A second account with one practice in its address book. */
  async function sharer(practice: string, specialty: string) {
    const prisma = getPrismaClient();
    const suffix = `sharer-${counter++}`;
    const user = await prisma.user.create({
      data: {
        username: `practitioner-suggest-${suffix}`,
        email: `practitioner-suggest-${suffix}@example.test`,
        timezone: "Europe/Berlin",
      },
    });
    await prisma.practitioner.create({
      data: {
        userId: user.id,
        name: `Dr. ${suffix}`,
        practice,
        specialty,
        locationEncrypted: encryptNote(`${practice} Straße 1`),
        phoneEncrypted: encryptNote("0234 7"),
      },
    });
    return user;
  }

  async function share(
    grantorId: string,
    data: {
      acceptedAt?: Date | null;
      revokedAt?: Date;
      expiresAt?: Date;
      scopeJson?: string[];
    } = {},
  ) {
    return getPrismaClient().accountGrant.create({
      data: {
        grantorId,
        granteeId: OWNER_ID,
        access: "READ",
        acceptedAt:
          data.acceptedAt === undefined ? new Date() : data.acceptedAt,
        revokedAt: data.revokedAt,
        revokedBy: data.revokedAt ? "GRANTOR" : undefined,
        expiresAt: data.expiresAt,
        scopeJson: data.scopeJson,
      },
    });
  }

  // Handed a GET request so the record resolver reads the method: without
  // one a switched read would count as a write.
  const getSuggestions = listSuggestions as unknown as (
    request: NextRequest,
  ) => Promise<Response>;

  async function read(): Promise<Suggestions> {
    const res = await getSuggestions(
      new NextRequest("http://localhost/api/practitioners/suggestions"),
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { data: Suggestions }).data;
  }

  it("adds a readable share's practices after the caller's own, folded across both", async () => {
    await getPrismaClient().practitioner.create({
      data: {
        userId: OWNER_ID,
        name: "Dr. Eigen",
        practice: "Praxis am Park",
        specialty: "Kardiologie",
      },
    });
    const whole = await sharer("Hausarztpraxis Nord", "Allgemeinmedizin");
    await share(whole.id);
    const profile = await sharer("PRAXIS AM PARK", "kardiologie");
    await share(profile.id, { scopeJson: ["profile", "labs"] });

    const data = await read();
    expect(data.practices.map((p) => p.practice)).toEqual([
      "Praxis am Park",
      "Hausarztpraxis Nord",
    ]);
    // The caller's entry keeps its spelling; the share fills only what it
    // left empty.
    expect(data.practices[0]).toEqual({
      practice: "Praxis am Park",
      location: "PRAXIS AM PARK Straße 1",
      phone: "0234 7",
    });
    expect(data.practices[1]).toEqual({
      practice: "Hausarztpraxis Nord",
      location: "Hausarztpraxis Nord Straße 1",
      phone: "0234 7",
    });
    expect(data.specialties).toEqual(["Kardiologie", "Allgemeinmedizin"]);
  });

  it("takes nothing from a share that is revoked, expired, pending, out of scope or on a record being deleted", async () => {
    const revoked = await sharer("Widerrufene Praxis", "Urologie");
    await share(revoked.id, { revokedAt: new Date() });
    const expired = await sharer("Abgelaufene Praxis", "Orthopädie");
    await share(expired.id, { expiresAt: new Date(Date.now() - 1000) });
    const pending = await sharer("Offene Praxis", "Radiologie");
    await share(pending.id, { acceptedAt: null });
    const scoped = await sharer("Laborpraxis", "Labormedizin");
    await share(scoped.id, { scopeJson: ["labs", "medications"] });
    const leaving = await sharer("Scheidende Praxis", "Pneumologie");
    await getPrismaClient().user.update({
      where: { id: leaving.id },
      data: { deletionRequestedAt: new Date() },
    });
    await share(leaving.id);
    // Shared the other way round: the caller opened their record to it.
    const reverse = await sharer("Umgekehrte Praxis", "Gynäkologie");
    await getPrismaClient().accountGrant.create({
      data: {
        grantorId: OWNER_ID,
        granteeId: reverse.id,
        access: "READ",
        acceptedAt: new Date(),
      },
    });
    // No share at all.
    await sharer("Fremde Praxis", "Neurologie");

    expect(await read()).toEqual({ practices: [], specialties: [] });
  });

  it("finds a live share behind fifty newer ones that confer nothing", async () => {
    const live = await sharer("Praxis hinter der Grenze", "Rheumatologie");
    await share(live.id);
    const prisma = getPrismaClient();
    for (let i = 0; i < 50; i++) {
      const pending = await prisma.user.create({
        data: {
          username: `practitioner-suggest-pending-${i}`,
          email: `practitioner-suggest-pending-${i}@example.test`,
        },
      });
      await share(
        pending.id,
        i % 2 === 0
          ? { acceptedAt: null }
          : { expiresAt: new Date(Date.now() - 1000) },
      );
    }

    expect((await read()).practices.map((p) => p.practice)).toEqual([
      "Praxis hinter der Grenze",
    ]);
  });

  it("files the owner's access trail only for a share whose rows were offered", async () => {
    const offered = await sharer("Angebotene Praxis", "Kardiologie");
    const offeredGrant = await share(offered.id);
    const prisma = getPrismaClient();
    const empty = await prisma.user.create({
      data: {
        username: "practitioner-suggest-empty",
        email: "practitioner-suggest-empty@example.test",
      },
    });
    const emptyGrant = await share(empty.id);

    await read();
    const { settleBackgroundTasks } =
      await import("@/lib/logging/background-tasks");
    await settleBackgroundTasks();

    const trail = await prisma.auditLog.findMany({
      where: { action: "sharing.record.accessed", actorUserId: OWNER_ID },
      select: { userId: true },
    });
    expect(trail.map((r) => r.userId)).toEqual([offered.id]);
    const grants = await prisma.accountGrant.findMany({
      where: { id: { in: [offeredGrant.id, emptyGrant.id] } },
      select: { id: true, lastUsedAt: true },
    });
    const used = new Map(grants.map((g) => [g.id, g.lastUsedAt]));
    expect(used.get(offeredGrant.id)).not.toBeNull();
    expect(used.get(emptyGrant.id)).toBeNull();
  });

  it("serves only the record a delegate is inside", async () => {
    const inside = await sharer("Praxis im Datensatz", "Dermatologie");
    await share(inside.id);
    const elsewhere = await sharer("Andere Praxis", "Augenheilkunde");
    await share(elsewhere.id);
    // The record the delegate is inside has a share of its own; its owner's
    // suggestions would include it, the delegate's do not.
    await getPrismaClient().accountGrant.create({
      data: {
        grantorId: elsewhere.id,
        granteeId: inside.id,
        access: "READ",
        acceptedAt: new Date(),
      },
    });
    await getPrismaClient().practitioner.create({
      data: { userId: OWNER_ID, name: "Dr. Eigen", practice: "Eigene Praxis" },
    });
    const session = await getPrismaClient().session.findFirstOrThrow({
      where: { userId: OWNER_ID },
    });
    await switchSessionTo(session.id, inside.id);

    const data = await read();
    expect(data.practices.map((p) => p.practice)).toEqual([
      "Praxis im Datensatz",
    ]);
    expect(data.specialties).toEqual(["Dermatologie"]);
  });
});
