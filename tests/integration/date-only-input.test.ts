/**
 * Date-only fields through the real routes and a real Postgres.
 *
 * Pinned here: "today" picked in Auckland in the morning, before noon UTC, is
 * accepted and stored as that day, whether the client sends `YYYY-MM-DD` or
 * the noon-UTC instant it sent before; a Los Angeles evening does not move to
 * the next day; a day after today in the profile zone is refused; a date of
 * birth sent as `YYYY-MM-DD` comes back as the same day.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { POST as createAllergy } from "@/app/api/allergies/route";
import { POST as createVaccination } from "@/app/api/vaccinations/route";
import { POST as createLab } from "@/app/api/labs/route";
import { PUT as putProfile } from "@/app/api/auth/profile/route";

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

const AUCKLAND_MORNING = "2026-11-29T20:00:00.000Z"; // 09:00 on 30 Nov there
const LA_EVENING = "2026-11-30T04:00:00.000Z"; // 20:00 on 29 Nov there

let sequence = 0;

async function signInAs(timezone: string): Promise<string> {
  const suffix = sequence++;
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: `dateonly-${suffix}`,
      email: `dateonly-${suffix}@example.test`,
      timezone,
    },
  });
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
  });
  headerJar.delete("authorization");
  cookieJar.set("healthlog_session", session.id);
  return user.id;
}

function json(method: string, url: string, body: unknown): never {
  return new Request(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as never;
}

const allergy = (onsetAt: string) =>
  createAllergy(
    json("POST", "/api/allergies", { substance: "Pollen", onsetAt }),
  );

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("an allergy onset of today, east of UTC before noon UTC", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(AUCKLAND_MORNING), toFake: ["Date"] });
  });

  it("is accepted as YYYY-MM-DD and stored as that day", async () => {
    const userId = await signInAs("Pacific/Auckland");
    const res = await allergy("2026-11-30");
    expect(res.status).toBe(201);
    const row = await getPrismaClient().allergy.findFirstOrThrow({
      where: { userId },
    });
    expect(row.onsetAt?.toISOString()).toBe("2026-11-30T12:00:00.000Z");
  });

  it("is accepted as the noon-UTC instant the app sent before", async () => {
    await signInAs("Pacific/Auckland");
    const res = await allergy("2026-11-30T12:00:00.000Z");
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.onsetAt).toBe("2026-11-30T12:00:00.000Z");
  });

  it("refuses tomorrow there", async () => {
    await signInAs("Pacific/Auckland");
    const res = await allergy("2026-12-01");
    expect(res.status).toBe(422);
  });

  it("takes a vaccination and a date-only lab reading on the same day", async () => {
    const userId = await signInAs("Pacific/Auckland");
    const dose = await createVaccination(
      json("POST", "/api/vaccinations", {
        occurredAt: "2026-11-30",
        vaccineName: "Influenza",
      }),
    );
    expect(dose.status).toBe(201);
    const lab = await createLab(
      json("POST", "/api/labs", {
        analyte: "Ferritin",
        value: 80,
        unit: "ng/mL",
        takenAt: "2026-11-30",
      }),
    );
    expect(lab.status).toBe(201);
    const prisma = getPrismaClient();
    const doseRow = await prisma.vaccinationRecord.findFirstOrThrow({
      where: { userId },
    });
    const labRow = await prisma.labResult.findFirstOrThrow({
      where: { userId },
    });
    expect(doseRow.occurredAt.toISOString()).toBe("2026-11-30T12:00:00.000Z");
    expect(labRow.takenAt.toISOString()).toBe("2026-11-30T12:00:00.000Z");
  });
});

describe("a Los Angeles evening", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date(LA_EVENING), toFake: ["Date"] });
  });

  it("stores today as today and refuses the UTC date, which is tomorrow there", async () => {
    const userId = await signInAs("America/Los_Angeles");
    expect((await allergy("2026-11-29")).status).toBe(201);
    expect((await allergy("2026-11-30")).status).toBe(422);
    const rows = await getPrismaClient().allergy.findMany({
      where: { userId },
    });
    expect(rows.map((r) => r.onsetAt?.toISOString())).toEqual([
      "2026-11-29T12:00:00.000Z",
    ]);
  });
});

describe("a date of birth", () => {
  it("round-trips YYYY-MM-DD as the same calendar day", async () => {
    const userId = await signInAs("Pacific/Auckland");
    const res = await putProfile(
      json("PUT", "/api/auth/profile", { dateOfBirth: "1984-02-29" }),
    );
    expect(res.status).toBe(200);
    const row = await getPrismaClient().user.findUniqueOrThrow({
      where: { id: userId },
      select: { dateOfBirth: true },
    });
    expect(row.dateOfBirth?.toISOString().slice(0, 10)).toBe("1984-02-29");
  });

  it("refuses a day that has not come yet, and saves the rest", async () => {
    const userId = await signInAs("Europe/Berlin");
    const res = await putProfile(
      json("PUT", "/api/auth/profile", {
        dateOfBirth: "2999-01-01",
        heightCm: 180,
      }),
    );
    const body = await res.json();
    expect(JSON.stringify(body)).toContain("dateOfBirth");
    const row = await getPrismaClient().user.findUniqueOrThrow({
      where: { id: userId },
      select: { dateOfBirth: true, heightCm: true },
    });
    expect(row.dateOfBirth).toBeNull();
    expect(row.heightCm).toBe(180);
  });
});
