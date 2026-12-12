/**
 * The add-doctor suggestions, against real Postgres: the record's own
 * practices and specialties, folded across case and spacing, with the address
 * and phone decrypted from the newest entry that has them, and nothing from
 * another account or a deleted entry.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { GET as listSuggestions } from "@/app/api/practitioners/suggestions/route";
import { encryptNote } from "@/lib/crypto/note-cipher";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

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
