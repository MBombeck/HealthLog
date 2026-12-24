/**
 * The side-effect log of every medication, not only a GLP-1 one, over the
 * real routes and the real database.
 *
 * Pinned here:
 *   - the list names what the medication offers (`data.taxonomy`), also while
 *     the log is empty: six entries for a tablet, the injection-site group
 *     beside them for an injection, the unchanged 22 for a GLP-1 medication;
 *   - every word of it, and `entryLabel` on every row, is in the reader's
 *     language: an app's `Accept-Language`, else the account's language;
 *   - `OTHER` without a note is refused with an error code a client can branch
 *     on, and nothing is stored; every entry is taken for every medication;
 *   - an entry travels the whole way: logged over the route, listed, backed
 *     up, wiped, restored, listed again the same, and in the exported report.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { GET, POST } from "@/app/api/medications/[id]/side-effects/route";
import { POST as EXPORT } from "@/app/api/export/health-record/route";
import { encrypt } from "@/lib/crypto";
import { encryptNote } from "@/lib/crypto/note-cipher";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import { parseBackupPayload } from "@/lib/validations/backup";

import { callRoute, type RouteAuth } from "../../kit/call-route";
import {
  makeAdmin,
  makeMedication,
  makeSession,
  makeToken,
  makeUser,
} from "../../kit/factories";
import { POST as RESTORE } from "../restore-job-driver";
import { getPrismaClient, truncateAllTables } from "../setup";

const prisma = getPrismaClient();
const ROUTE = "/api/medications/{id}/side-effects";

interface Row {
  id: string;
  entry: string;
  entryLabel: string;
  category: string;
  severity: number;
  occurredAt: string;
  notes: string | null;
}

interface List {
  items: Row[];
  taxonomy: {
    set: string;
    groups: Array<{
      key: string;
      label: string | null;
      entries: Array<{ entry: string; label: string; noteRequired: boolean }>;
    }>;
    severity: Array<{ value: number; label: string }>;
    noteMaxLength: number;
  };
}

beforeEach(async () => {
  await truncateAllTables(prisma);
});

function list(
  medicationId: string,
  auth: RouteAuth,
  headers?: Record<string, string>,
) {
  return callRoute<List>(GET, {
    method: "GET",
    route: ROUTE,
    params: { id: medicationId },
    auth,
    headers,
  });
}

function log(medicationId: string, auth: RouteAuth, body: object) {
  return callRoute<Row>(POST, {
    method: "POST",
    route: ROUTE,
    params: { id: medicationId },
    auth,
    body,
  });
}

describe("what a medication offers", () => {
  it("names the list of a tablet, an injection and a GLP-1 medication while the log is empty", async () => {
    const owner = await makeUser();
    const auth = await makeSession(owner);
    const tablet = await makeMedication(owner, { trackIntake: false });
    const injection = await makeMedication(owner, {
      deliveryForm: "INJECTION",
    });
    const glp1 = await makeMedication(owner, { treatmentClass: "GLP1" });

    const answers = await Promise.all(
      [tablet, injection, glp1].map((m) => list(m.id, auth)),
    );

    for (const answer of answers) {
      expect(answer.status).toBe(200);
      expect(answer.data.items).toEqual([]);
      expect(answer.data.taxonomy.noteMaxLength).toBe(280);
      expect(answer.data.taxonomy.severity).toHaveLength(5);
    }
    expect(
      answers.map((a) => [
        a.data.taxonomy.set,
        a.data.taxonomy.groups.map((g) => [g.key, g.entries.length]),
      ]),
    ).toEqual([
      ["general", [["COMMON", 6]]],
      [
        "general",
        [
          ["COMMON", 6],
          ["INJECTION_SITE", 4],
        ],
      ],
      [
        "glp1",
        [
          ["GI", 5],
          ["METABOLIC", 4],
          ["INJECTION_SITE", 4],
          ["COGNITIVE", 5],
          ["GLP1_SPECIFIC", 4],
        ],
      ],
    ]);
  });

  it("answers an app in the language it asks for, else in the account's", async () => {
    const owner = await makeUser({ locale: "en" });
    const auth = await makeToken(owner);
    const med = await makeMedication(owner);
    expect(
      (await log(med.id, auth, { entry: "SKIN_REACTION", severity: 1 })).data
        .entryLabel,
    ).toBe("Skin reaction");

    const german = await list(med.id, auth, { "accept-language": "de-DE" });
    expect(german.data.items[0]).toMatchObject({
      entry: "SKIN_REACTION",
      category: "GENERAL",
      entryLabel: "Hautreaktion",
    });
    expect(
      german.data.taxonomy.groups[0]!.entries.find((e) => e.entry === "OTHER"),
    ).toEqual({ entry: "OTHER", label: "Sonstiges", noteRequired: true });
    expect(german.data.taxonomy.severity[0]!.label).toBe("Leicht");

    const stored = await list(med.id, auth);
    expect(stored.data.items[0]!.entryLabel).toBe("Skin reaction");
  });
});

describe("what a medication takes", () => {
  it.each([
    ["missing", {}],
    ["null", { notes: null }],
    ["blank", { notes: "  \n " }],
  ])("refuses Other with a %s note and stores nothing", async (_n, extra) => {
    const owner = await makeUser();
    const med = await makeMedication(owner);

    const res = await log(med.id, await makeSession(owner), {
      entry: "OTHER",
      severity: 2,
      ...extra,
    });

    expect(res.status).toBe(422);
    expect(res.error).toBe("A note is required for this entry");
    expect(res.meta?.errorCode).toBe("medication.sideEffect.noteRequired");
    expect((res.body as { details: unknown }).details).toEqual({
      issues: [
        {
          path: "notes",
          code: "custom",
          message: "A note is required for this entry",
        },
      ],
    });
    expect(await prisma.medicationSideEffect.count()).toBe(0);
  });

  it("takes an entry the medication does not offer", async () => {
    const owner = await makeUser();
    const auth = await makeSession(owner);
    const tablet = await makeMedication(owner);
    const glp1 = await makeMedication(owner, { treatmentClass: "GLP1" });

    const vomiting = await log(tablet.id, auth, {
      entry: "VOMITING",
      severity: 3,
    });
    const skin = await log(glp1.id, auth, {
      entry: "SKIN_REACTION",
      severity: 1,
    });

    expect([vomiting.status, skin.status]).toEqual([201, 201]);
    expect(vomiting.data).toMatchObject({ category: "GI" });
    expect(skin.data).toMatchObject({ category: "GENERAL" });
  });
});

describe("the whole way", () => {
  it("brings an entry back from a backup the way it was logged, and into the report", async () => {
    const owner = await makeAdmin({ locale: "en" });
    const session = await makeSession(owner);
    const token = await makeToken(owner);
    const med = await makeMedication(owner, { name: "Ramipril" });
    // Stopped since: the report still names what was noted while it ran.
    const stopped = await makeMedication(owner, {
      name: "Old tablet",
      active: false,
    });

    const other = await log(med.id, session, {
      entry: "OTHER",
      severity: 2,
      occurredAt: "2026-05-14T18:30:00.000Z",
      notes: "Dry mouth",
    });
    expect(other.status).toBe(201);
    await log(med.id, session, {
      entry: "NAUSEA",
      severity: 1,
      occurredAt: "2026-05-10T08:00:00.000Z",
    });
    await log(stopped.id, session, {
      entry: "SKIN_REACTION",
      severity: 4,
      occurredAt: "2026-05-12T08:00:00.000Z",
    });
    const before = await list(med.id, session);
    expect(before.data.items.map((i) => [i.entry, i.notes])).toEqual([
      ["OTHER", "Dry mouth"],
      ["NAUSEA", null],
    ]);

    const { payload } = await buildFullBackupPayload(prisma, owner.id, {
      purpose: "disaster-recovery",
    });
    const backup = await prisma.dataBackup.create({
      data: {
        userId: owner.id,
        type: "SIDE_EFFECT_ROUND_TRIP",
        data: encrypt(
          JSON.stringify(parseBackupPayload(JSON.stringify(payload))),
        ),
      },
    });
    await prisma.medication.deleteMany({ where: { userId: owner.id } });
    expect(await prisma.medicationSideEffect.count()).toBe(0);

    const restored = await callRoute(RESTORE, {
      method: "POST",
      route: "/api/admin/backups/{id}/restore",
      params: { id: backup.id },
      auth: session,
      body: { confirm: "RESTORE" },
      contract: { skip: "the driver answers the finished job, not the 202" },
    });
    expect(restored.status).toBe(200);

    const after = await list(med.id, session);
    expect(after.data.items).toEqual(before.data.items);

    const exported = await callRoute(EXPORT, {
      method: "POST",
      route: "/api/export/health-record",
      auth: token,
      body: {
        format: "fhir",
        range: {
          startDate: "2026-05-01T00:00:00.000Z",
          endDate: "2026-05-31T00:00:00.000Z",
        },
        selection: { v: 2, leaves: ["MEDICATION_SIDE_EFFECTS"] },
      },
    });
    expect(exported.status).toBe(200);
    const bundle = JSON.stringify(exported.body);
    expect(bundle).toContain("Dry mouth");
    expect(bundle).toContain("Skin reaction");
    expect(bundle).toContain("Old tablet");
  });
});

describe("the report section", () => {
  const RANGE = {
    start: new Date("2026-05-01T00:00:00.000Z"),
    end: new Date("2026-05-31T00:00:00.000Z"),
    days: 30,
  };
  const only = selectionFromLeaves(["MEDICATION_SIDE_EFFECTS"]);

  function seed(
    userId: string,
    medicationId: string,
    day: string,
    note: Uint8Array<ArrayBuffer> | null = null,
  ) {
    return {
      userId,
      medicationId,
      category: "GI" as const,
      entry: "NAUSEA" as const,
      severity: 2,
      occurredAt: new Date(`2026-${day}T08:00:00.000Z`),
      notesEncrypted: note,
    };
  }

  it("groups the window's entries by medication, newest first, and leaves the rest out", async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const a = await makeMedication(owner, { name: "Alpha" });
    const b = await makeMedication(owner, {
      name: "Beta",
      treatmentClass: "GLP1",
    });
    await makeMedication(owner, { name: "Without entries" });
    const theirs = await makeMedication(other, { name: "Theirs" });
    await prisma.medicationSideEffect.createMany({
      data: [
        seed(owner.id, a.id, "05-03", encryptNote("after lunch")),
        seed(owner.id, a.id, "05-20"),
        seed(owner.id, b.id, "05-25", new Uint8Array([1, 2, 3])),
        seed(owner.id, a.id, "04-30"),
        seed(owner.id, a.id, "06-02"),
        seed(other.id, theirs.id, "05-10"),
      ],
    });

    const data = await collectDoctorReportData(owner.id, RANGE, only);

    expect(data.medicationSideEffects).toEqual({
      medications: [
        {
          id: b.id,
          name: "Beta",
          entries: [
            {
              occurredAt: "2026-05-25T08:00:00.000Z",
              entry: "NAUSEA",
              severity: 2,
              note: null,
              noteUnreadable: true,
            },
          ],
        },
        {
          id: a.id,
          name: "Alpha",
          entries: [
            {
              occurredAt: "2026-05-20T08:00:00.000Z",
              entry: "NAUSEA",
              severity: 2,
              note: null,
              noteUnreadable: false,
            },
            {
              occurredAt: "2026-05-03T08:00:00.000Z",
              entry: "NAUSEA",
              severity: 2,
              note: "after lunch",
              noteUnreadable: false,
            },
          ],
        },
      ],
      truncation: null,
    });
    // The leaf does not bring the medication list with it.
    expect(data.medications).toEqual([]);
  });

  it("keeps the 200 newest entries and names the cut", async () => {
    const owner = await makeUser();
    const med = await makeMedication(owner);
    const start = RANGE.start.getTime();
    await prisma.medicationSideEffect.createMany({
      data: Array.from({ length: 203 }, (_, i) => ({
        ...seed(owner.id, med.id, "05-01"),
        occurredAt: new Date(start + i * 60_000),
      })),
    });

    const data = await collectDoctorReportData(owner.id, RANGE, only);

    const section = data.medicationSideEffects!;
    expect(section.truncation).toEqual({ total: 203, included: 200 });
    expect(section.medications[0]!.entries).toHaveLength(200);
    expect(section.medications[0]!.entries.at(-1)!.occurredAt).toBe(
      new Date(start + 3 * 60_000).toISOString(),
    );
  });

  it("is absent without the leaf and without an entry", async () => {
    const owner = await makeUser();
    const med = await makeMedication(owner);
    expect(
      (await collectDoctorReportData(owner.id, RANGE, only))
        .medicationSideEffects,
    ).toBeNull();
    await prisma.medicationSideEffect.create({
      data: seed(owner.id, med.id, "05-10"),
    });
    expect(
      (
        await collectDoctorReportData(
          owner.id,
          RANGE,
          selectionFromLeaves(["MEDICATION_LIST", "GLP1_THERAPY"]),
        )
      ).medicationSideEffects,
    ).toBeNull();
  });
});
