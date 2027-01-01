/**
 * Vaccinations in every FHIR surface, against a real Postgres: the file export
 * (alone and in the package), the read face, `$everything` and the download
 * behind a share link, and the way back through the FHIR import.
 *
 * The private note leaves through none of them; a selection without the
 * vaccinations, or the module switched off, empties all of them; another
 * account's doses appear in none; a share link says no more about a dose than
 * the page behind it.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/jobs/reminder-satisfy", () => ({
  enqueueReminderSatisfy: vi.fn(async () => {}),
}));
vi.mock("@/lib/emergency-card/wallet-pass/queues", () => ({
  enqueueWalletRefresh: vi.fn(async () => undefined),
}));

import { GET as SEARCH } from "@/app/api/fhir/Immunization/route";
import { GET as READ } from "@/app/api/fhir/Immunization/[id]/route";
import { GET as EVERYTHING } from "@/app/api/fhir/Patient/$everything/route";
import { POST as EXPORT } from "@/app/api/export/health-record/route";
import { POST as SHARE } from "@/app/api/share-links/route";
import { POST as UNLOCK } from "@/app/api/c/[token]/unlock/route";
import { GET as SHARED_FHIR } from "@/app/c/[token]/fhir/route";
import type { User } from "@/generated/prisma/client";
import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { FHIR_READ_SCOPE } from "@/lib/fhir/rest";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeToken, makeUser } from "../kit/factories";
import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const DAY_MS = 24 * 60 * 60 * 1000;
const NOTE = "Fever for two days";
const LEAVES = ["WEIGHT", "IMMUNIZATIONS"];

type Json = Record<string, unknown>;

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

beforeEach(async () => {
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
});

/** An account with one dose carrying every field, and one by name alone. */
async function seed(
  lot: string,
  account: { leaves?: string[]; moduleOff?: boolean; user?: User } = {},
) {
  const user =
    account.user ??
    (await makeUser({
      timezone: "Europe/Berlin",
      reportSelectionJson: { v: 2, leaves: account.leaves ?? LEAVES },
      modulePreferencesJson: account.moduleOff ? { vaccinations: false } : {},
    }));
  const practitioner = await prisma.practitioner.create({
    data: { userId: user.id, name: `Practice ${lot}` },
  });
  const dose = await prisma.vaccinationRecord.create({
    data: {
      userId: user.id,
      occurredAt: new Date("2024-05-03T12:00:00.000Z"),
      antigenSlug: "tdap-ipv",
      vaccineName: `Wording ${lot}`,
      doseNumber: 2,
      seriesDoses: 4,
      lotNumber: lot,
      lotExpiresOn: new Date("2025-11-30T00:00:00.000Z"),
      site: "RIGHT_THIGH",
      practitionerId: practitioner.id,
      noteEncrypted: encryptToBytes(NOTE),
    },
  });
  const plain = await prisma.vaccinationRecord.create({
    data: {
      userId: user.id,
      occurredAt: new Date("1987-02-14T12:00:00.000Z"),
      vaccineName: `Old card ${lot}`,
    },
  });
  return { user, dose, plain };
}

function dosesOf(bundle: unknown): Json[] {
  const entry = (bundle as { entry?: Array<{ resource: Json }> }).entry ?? [];
  return entry
    .map((e) => e.resource)
    .filter((r) => r.resourceType === "Immunization");
}

const readToken = (user: User) =>
  makeToken(user, { permissions: [FHIR_READ_SCOPE] });

async function exportFile(
  auth: RouteAuth,
  format: "fhir" | "package",
  leaves: string[] = LEAVES,
): Promise<{ raw: string; bundle: unknown }> {
  const bytes: { current: Uint8Array | null } = { current: null };
  const res = await callRoute(
    async (request, ctx) => {
      const answer = await (
        EXPORT as unknown as (r: unknown, c: unknown) => Promise<Response>
      )(request, ctx);
      bytes.current = new Uint8Array(await answer.clone().arrayBuffer());
      return answer;
    },
    {
      method: "POST",
      route: "/api/export/health-record",
      auth,
      body: { format, selection: { v: 2, leaves } },
    },
  );
  expect(res.status).toBe(200);
  const raw =
    format === "package"
      ? strFromU8(unzipSync(bytes.current!)["bundle.json"])
      : strFromU8(bytes.current!);
  return { raw, bundle: JSON.parse(raw) };
}

/** The FHIR download of a fresh share link, unlocked as its reader would. */
async function sharedFile(owner: User, leaves: string[] = LEAVES) {
  const made = await callRoute(SHARE, {
    method: "POST",
    route: "/api/share-links",
    auth: await makeSession(owner),
    body: {
      label: "Practice",
      rangeStart: new Date(Date.now() - 30 * DAY_MS).toISOString(),
      rangeEnd: null,
      selection: { v: 2, leaves },
      expiresAt: new Date(Date.now() + 7 * DAY_MS).toISOString(),
    },
  });
  expect(made.status).toBe(201);
  const link = made.data as Record<"token" | "passphrase", string>;
  const params = { params: Promise.resolve({ token: link.token }) };
  const call = (handler: unknown, request: Request) =>
    (handler as (r: Request, c: unknown) => Promise<Response>)(request, params);
  cookieJar.clear();
  const unlocked = await call(
    UNLOCK,
    new Request(`http://localhost/api/c/${link.token}/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ passphrase: link.passphrase }),
    }),
  );
  expect(unlocked.status).toBe(200);
  const res = await call(
    SHARED_FHIR,
    new Request(`http://localhost/c/${link.token}/fhir`),
  );
  expect(res.status).toBe(200);
  const raw = await res.text();
  return { raw, bundle: JSON.parse(raw) as unknown };
}

async function readFace(auth: RouteAuth) {
  const search = await callRoute(SEARCH, {
    method: "GET",
    route: "/api/fhir/Immunization",
    auth,
  });
  const everything = await callRoute(EVERYTHING, {
    method: "GET",
    route: "/api/fhir/Patient/$everything",
    query: { _count: 200 },
    auth,
  });
  expect([search.status, everything.status]).toEqual([200, 200]);
  return { search: search.body, everything: everything.body };
}

/** What all four surfaces answer for one account. */
async function everySurface(owner: User, leaves: string[] = LEAVES) {
  const face = await readFace(await readToken(owner));
  // The exports last: they store their selection as the account's own.
  const shared = await sharedFile(owner, leaves);
  const file = await exportFile(await makeSession(owner), "fhir", leaves);
  const zip = await exportFile(await makeSession(owner), "package", leaves);
  return {
    search: face.search,
    everything: face.everything,
    shared: shared.bundle,
    file: file.bundle,
    package: zip.bundle,
  };
}

async function importFile(userId: string, bundle: unknown) {
  const dir = mkdtempSync(join(tmpdir(), "fhir-imm-"));
  cleanup.push(dir);
  const uploadPath = join(dir, "upload.bin");
  writeFileSync(uploadPath, JSON.stringify(bundle));
  const job = await prisma.importJob.create({
    data: { userId, kind: "fhir_bundle", status: "queued", uploadBytes: 1 },
  });
  const { runRecordFileImport } =
    await import("@/lib/jobs/record-file-import-worker");
  await runRecordFileImport({
    kind: "fhir_bundle",
    userId,
    importJobId: job.id,
    uploadPath,
  });
  const done = await prisma.importJob.findUniqueOrThrow({
    where: { id: job.id },
  });
  expect(done.status).toBe("done");
  const { lines } = done.result as {
    lines: Array<{ key: string; imported: number; duplicates: number }>;
  };
  return lines.find((line) => line.key === "vaccination");
}

const recordOf = async (userId: string) =>
  (
    await prisma.vaccinationRecord.findMany({
      where: { userId, deletedAt: null },
      orderBy: { occurredAt: "asc" },
    })
  ).map((row) => ({
    day: row.occurredAt.toISOString().slice(0, 10),
    antigenSlug: row.antigenSlug,
    vaccineName: row.vaccineName,
    doseNumber: row.doseNumber,
    seriesDoses: row.seriesDoses,
    lotNumber: row.lotNumber,
    lotExpiresOn: row.lotExpiresOn?.toISOString().slice(0, 10) ?? null,
    site: row.site,
  }));

describe("vaccinations on every FHIR surface", () => {
  it("carries each dose with its batch expiry, and no surface carries the note or another account", async () => {
    const { user } = await seed("LOT-OWN");
    await seed("LOT-FOREIGN");

    for (const [surface, bundle] of Object.entries(await everySurface(user))) {
      const doses = dosesOf(bundle);
      expect(doses, surface).toHaveLength(2);
      expect(
        doses.find((d) => d.lotNumber === "LOT-OWN"),
        surface,
      ).toMatchObject({
        status: "completed",
        occurrenceDateTime: "2024-05-03",
        expirationDate: "2025-11-30",
      });
      const raw = JSON.stringify(bundle);
      expect(raw, surface).not.toContain(NOTE);
      expect(raw, surface).not.toContain("LOT-FOREIGN");
    }
  });

  it("names the vaccinations in the document's own section", async () => {
    const { user } = await seed("LOT-1");
    const { bundle } = await exportFile(await makeSession(user), "fhir");
    const { entry } = bundle as {
      entry: Array<{ fullUrl: string; resource: Json }>;
    };
    const sections = entry[0].resource.section as Array<{
      title: string;
      entry?: Array<{ reference: string }>;
    }>;
    const section = sections.find((s) => s.title === "Vaccinations");
    expect(section?.entry?.map((e) => e.reference)).toEqual(
      entry
        .filter((e) => e.resource.resourceType === "Immunization")
        .map((e) => e.fullUrl),
    );
  });

  it("carries none while the vaccinations module is off", async () => {
    const { user } = await seed("LOT-1", { moduleOff: true });
    for (const [surface, bundle] of Object.entries(await everySurface(user))) {
      expect(dosesOf(bundle), surface).toEqual([]);
      expect(JSON.stringify(bundle), surface).not.toContain("LOT-1");
    }
  });

  it("carries none when the selection leaves them out", async () => {
    const leaves = ["WEIGHT"];
    const { user } = await seed("LOT-1", { leaves });
    const surfaces = await everySurface(user, leaves);
    for (const [surface, bundle] of Object.entries(surfaces)) {
      expect(dosesOf(bundle), surface).toEqual([]);
      expect(JSON.stringify(bundle), surface).not.toContain("LOT-1");
    }
  });

  it("carries neither a deleted dose, nor a booster to come, nor a dose dated ahead", async () => {
    const { user, dose, plain } = await seed("LOT-1");
    await prisma.vaccinationRecord.update({
      where: { id: dose.id },
      data: { deletedAt: new Date() },
    });
    await prisma.vaccinationRecord.create({
      data: {
        userId: user.id,
        occurredAt: new Date(Date.now() + 40 * DAY_MS),
        vaccineName: "Planned dose",
      },
    });
    await prisma.measurementReminder.create({
      data: {
        userId: user.id,
        label: "Tetanus booster reminder",
        intervalDays: 3650,
        anchorDate: new Date(Date.now() - 4000 * DAY_MS),
      },
    });
    await prisma.encounter.create({
      data: {
        userId: user.id,
        occurredAt: new Date(Date.now() - DAY_MS),
        status: "NO_SHOW",
        kind: "PREVENTIVE",
        reasonEncrypted: encryptToBytes("Missed vaccination visit"),
      },
    });

    for (const [surface, bundle] of Object.entries(await everySurface(user))) {
      expect(
        dosesOf(bundle).map((d) => (d.vaccineCode as Json).text),
        surface,
      ).toEqual([plain.vaccineName]);
      const raw = JSON.stringify(bundle);
      expect(raw, surface).not.toContain("booster reminder");
      expect(raw, surface).not.toContain("Missed vaccination");
    }
  });

  it("tells a share link's reader no more than the page does", async () => {
    const { user } = await seed("LOT-1");
    const { raw, bundle } = await sharedFile(user);
    const shared = dosesOf(bundle).find((d) => d.lotNumber === "LOT-1")!;
    expect((shared.vaccineCode as Json).text).toBe("Tdap-IPV (four-in-one)");
    expect(shared).not.toHaveProperty("site");
    expect(shared).not.toHaveProperty("performer");
    expect(raw).not.toContain("Wording LOT-1");
    expect(raw).not.toContain("Practice LOT-1");

    // The owner's own file has them.
    const own = await exportFile(await makeSession(user), "fhir");
    expect(own.raw).toContain("Wording LOT-1");
    expect(own.raw).toContain("Practice LOT-1");
  });
});

describe("who may read GET /api/fhir/Immunization", () => {
  it("reads a dose back by id, and answers not-found for another account's", async () => {
    const own = await seed("LOT-OWN");
    const foreign = await seed("LOT-FOREIGN");
    const auth = await readToken(own.user);
    const { search } = await readFace(auth);
    const foreignFace = await readFace(await readToken(foreign.user));

    const read = (id: unknown) =>
      callRoute(READ, {
        method: "GET",
        route: "/api/fhir/Immunization/{id}",
        params: { id: String(id) },
        auth,
      });
    for (const dose of dosesOf(search)) {
      const single = await read(dose.id);
      expect(single.status).toBe(200);
      expect(single.body).toEqual(dose);
    }
    for (const dose of dosesOf(foreignFace.search)) {
      const refused = await read(dose.id);
      expect(refused.status).toBe(404);
      expect(JSON.stringify(refused.body)).not.toContain("LOT-FOREIGN");
    }
  });

  it("refuses a token without the scope", async () => {
    const { user } = await seed("LOT-1");
    const auth = await makeToken(user, { permissions: ["measurements:write"] });
    for (const [handler, route, params] of [
      [SEARCH, "/api/fhir/Immunization", undefined],
      [READ, "/api/fhir/Immunization/{id}", { id: "x" }],
    ] as const) {
      const res = await callRoute(handler, {
        method: "GET",
        route,
        params,
        auth,
      });
      expect(res.status, route).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain("LOT-1");
    }
  });

  it("keeps a guardian's doses and a managed profile's apart", async () => {
    const { createManagedProfile } =
      await import("@/lib/managed-profiles/create");
    const guardian = await seed("LOT-GUARDIAN");
    const { profile } = await createManagedProfile({
      creatorId: guardian.user.id,
      displayName: "Child record",
      dateOfBirth: null,
      locale: "en",
      timezone: "Europe/Berlin",
    });
    const child = await prisma.user.findUniqueOrThrow({
      where: { id: profile.id },
    });
    await seed("LOT-CHILD", { user: child });

    // A token reads its own account: it carries no record to stand in.
    const face = await readFace(await readToken(guardian.user));
    for (const bundle of Object.values(face)) {
      expect(JSON.stringify(bundle)).toContain("LOT-GUARDIAN");
      expect(JSON.stringify(bundle)).not.toContain("LOT-CHILD");
    }

    // The export follows the record the guardian stands in.
    const session = await makeSession(guardian.user);
    await switchSessionTo(session.sessionId, profile.id);
    const { raw, bundle } = await exportFile(session, "fhir");
    expect(dosesOf(bundle)).toHaveLength(2);
    expect(raw).toContain("LOT-CHILD");
    expect(raw).not.toContain("LOT-GUARDIAN");
    expect(raw).not.toContain(NOTE);

    // So does the read face in a browser session.
    for (const bundle of Object.values(await readFace(session))) {
      expect(JSON.stringify(bundle)).toContain("LOT-CHILD");
      expect(JSON.stringify(bundle)).not.toContain("LOT-GUARDIAN");
    }

    // $everything asks for the guardian's second factor, not the profile's.
    await prisma.user.update({
      where: { id: guardian.user.id },
      data: { totpConfirmedAt: new Date() },
    });
    const everything = (auth: RouteAuth) =>
      callRoute(EVERYTHING, {
        method: "GET",
        route: "/api/fhir/Patient/$everything",
        query: { _count: 200 },
        auth,
      });
    const refused = await everything(session);
    expect(refused.status).toBe(401);
    expect(JSON.stringify(refused.body)).not.toContain("LOT-CHILD");
    const proven = await makeSession(guardian.user, {
      mfaVerifiedAt: new Date(),
    });
    await switchSessionTo(proven.sessionId, profile.id);
    const allowed = await everything(proven);
    expect(allowed.status).toBe(200);
    expect(JSON.stringify(allowed.body)).toContain("LOT-CHILD");
  });
});

describe("the way back through the FHIR import", () => {
  it("writes the same vaccinations into another account, once", async () => {
    const { user } = await seed("LOT-1");
    // By the catalogue alone, and given today.
    await prisma.vaccinationRecord.create({
      data: {
        userId: user.id,
        occurredAt: new Date(
          `${new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date())}T12:00:00.000Z`,
        ),
        antigenSlug: "influenza",
        site: "NASAL",
      },
    });
    const first = await exportFile(await makeSession(user), "fhir");
    const other = await makeUser({ timezone: "Europe/Berlin" });

    expect(await importFile(other.id, first.bundle)).toMatchObject({
      imported: 3,
    });
    expect(await recordOf(other.id)).toEqual(await recordOf(user.id));

    // The same file, a newer export after an older dose was added, and the
    // read face, whose entries carry another address.
    expect(await importFile(other.id, first.bundle)).toMatchObject({
      imported: 0,
      duplicates: 3,
    });
    await prisma.vaccinationRecord.create({
      data: {
        userId: user.id,
        occurredAt: new Date("1986-01-01T12:00:00.000Z"),
        antigenSlug: "polio",
      },
    });
    const newer = await exportFile(await makeSession(user), "fhir");
    expect(await importFile(other.id, newer.bundle)).toMatchObject({
      imported: 1,
      duplicates: 3,
    });
    const { search } = await readFace(await readToken(user));
    expect(await importFile(other.id, search)).toMatchObject({
      imported: 0,
      duplicates: 4,
    });
    expect(await recordOf(other.id)).toEqual(await recordOf(user.id));
  });

  it("adds nothing to the account the file came from, a deleted dose included", async () => {
    const { user, dose } = await seed("LOT-1");
    const { bundle } = await exportFile(await makeSession(user), "fhir");
    await prisma.vaccinationRecord.update({
      where: { id: dose.id },
      data: { deletedAt: new Date() },
    });
    const before = await recordOf(user.id);
    expect(await importFile(user.id, bundle)).toMatchObject({
      imported: 0,
      duplicates: 2,
    });
    expect(await recordOf(user.id)).toEqual(before);
  });
});
