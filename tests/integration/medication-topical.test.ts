/**
 * Creams (#2278): a medication on the skin, dosed in applications.
 *
 * Three readers of one record: the web, an app that says it knows the names,
 * and an app released before them, which gets words it can show and may save
 * the medication without losing either name.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as recordIntake } from "@/app/api/medications/[id]/intake/route";
import {
  GET as readInventory,
  POST as addPack,
} from "@/app/api/medications/[id]/inventory/route";
import { PATCH as editPack } from "@/app/api/medications/[id]/inventory/[itemId]/route";
import {
  GET as readMedication,
  PUT as updateMedication,
} from "@/app/api/medications/[id]/route";
import {
  GET as listMedications,
  POST as createMedication,
} from "@/app/api/medications/route";

import { GET as readCard } from "@/app/api/emergency-card/route";
import { GET as readOverview } from "@/app/api/insights/comprehensive/route";
import { GET as readEras } from "@/app/api/medications/[id]/schedule-revisions/route";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import { buildFhirDocumentBundle } from "@/lib/fhir/build-bundle";
import { importRecordResource } from "@/lib/import/fhir-bundle/records";
import { runMedicationLowStockTick } from "@/lib/jobs/medication-low-stock";
import { textToStream } from "@/lib/import/csv-stream";
import { importMedicationsCsv } from "@/lib/import/medications-csv";
import { medicationsCsvQuerySchema } from "@/lib/validations/record-import";
import type { MedicationDetailSnapshot } from "@/components/medications/detail/medication-detail-tabs";
import { snapshotToWizardPayload } from "@/components/medications/detail/snapshot-wizard-payload";
import {
  buildCreateBody,
  hydrateWizardPayload,
} from "@/components/medications/wizard/wizard-payload";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import { shownDeliveryForm } from "@/lib/medications/delivery-form";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeToken, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
type Reader = "web" | "olderApp" | "currentApp";
let auth: Record<Reader, RouteAuth>;

interface Wire {
  id: string;
  dose: string;
  deliveryForm: string;
  schedules: { dose: string | null }[];
  offeredInjectionSites: string[];
  stockUnitsRemaining: number | null;
  stockDosesRemaining: number | null;
  runwayDays: number | null;
}
interface Pack {
  id: string;
  state: string;
  unitsTotal: number | null;
  unitsRemaining: number | null;
}

beforeEach(async () => {
  await truncateAllTables(prisma);
  const user = await makeUser({ timezone: "UTC", locale: "de" });
  const token = await makeToken(user);
  auth = {
    web: await makeSession(user),
    olderApp: token,
    currentApp: token,
  };
});

function call<T>(
  handler: Parameters<typeof callRoute>[0],
  method: string,
  route: string,
  reader: Reader,
  params?: Record<string, string>,
  body?: Record<string, unknown>,
) {
  return callRoute<T>(handler, {
    method: method as "GET",
    route,
    params,
    body,
    auth: auth[reader],
    headers:
      reader === "web"
        ? {}
        : {
            "Accept-Language": "de",
            "X-HealthLog-Hero-Item-Kinds":
              reader === "currentApp"
                ? "feature_offer,medication.topical"
                : "feature_offer,sleep_rating",
          },
  });
}

const ONE = "/api/medications/{id}";
const PACKS = "/api/medications/{id}/inventory";
const read = async (id: string, reader: Reader) =>
  (await call<Wire>(readMedication, "GET", ONE, reader, { id })).data;
const listed = async (reader: Reader) =>
  (await call<Wire[]>(listMedications, "GET", "/api/medications", reader))
    .data[0];
const save = (id: string, reader: Reader, body: Record<string, unknown>) =>
  call<Wire>(updateMedication, "PUT", ONE, reader, { id }, body);
const packs = async (id: string, reader: Reader) =>
  (
    await call<{ items: Pack[]; summary: unknown }>(
      readInventory,
      "GET",
      PACKS,
      reader,
      { id },
    )
  ).data;

async function createCream(extra: Record<string, unknown> = {}) {
  const res = await call<Wire>(
    createMedication,
    "POST",
    "/api/medications",
    "web",
    undefined,
    {
      name: "Test cream",
      dose: "1 applications",
      deliveryForm: "TOPICAL",
      schedules: [
        { windowStart: "08:00", windowEnd: "09:00", dose: "2 applications" },
      ],
      ...extra,
    },
  );
  expect(res.status).toBe(201);
  return res.data;
}

describe("the names each reader gets", () => {
  it("serves them to the web and to an app that names the key", async () => {
    const { id } = await createCream();
    for (const reader of ["web", "currentApp"] as const) {
      for (const med of [await read(id, reader), await listed(reader)]) {
        expect(med).toMatchObject({
          deliveryForm: "TOPICAL",
          dose: "1 applications",
          schedules: [{ dose: "2 applications" }],
          offeredInjectionSites: [],
        });
        expect(med).not.toHaveProperty("appliedToSkin");
      }
    }
  });

  it("gives an older app words it can show", async () => {
    const { id } = await createCream();
    for (const med of [await read(id, "olderApp"), await listed("olderApp")]) {
      expect(med).toMatchObject({
        deliveryForm: "OTHER",
        dose: "1\u00a0Anwendung",
        schedules: [{ dose: "2\u00a0Anwendungen" }],
      });
    }
  });

  it("stores a row the previous image can read", async () => {
    const { id } = await createCream();
    expect(
      await prisma.medication.findUniqueOrThrow({
        where: { id },
        select: { deliveryForm: true, appliedToSkin: true },
      }),
    ).toEqual({ deliveryForm: "OTHER", appliedToSkin: true });
  });
});

describe("an edit", () => {
  it("from an older app keeps what the app was not shown", async () => {
    const { id } = await createCream();
    const shown = await read(id, "olderApp");
    const saved = await save(id, "olderApp", {
      name: "Renamed",
      dose: shown.dose,
      deliveryForm: shown.deliveryForm,
      schedules: [
        {
          windowStart: "08:00",
          windowEnd: "09:00",
          dose: shown.schedules[0].dose,
        },
      ],
    });
    expect(saved.data.deliveryForm).toBe("OTHER");
    expect(await read(id, "web")).toMatchObject({
      name: "Renamed",
      deliveryForm: "TOPICAL",
      dose: "1 applications",
      schedules: [{ dose: "2 applications" }],
    });
  });

  it("lets every client leave the skin, and a knowing one say OTHER", async () => {
    const { id } = await createCream();
    await save(id, "olderApp", { deliveryForm: "ORAL" });
    expect((await read(id, "web")).deliveryForm).toBe("ORAL");
    await save(id, "olderApp", { deliveryForm: "OTHER" });
    expect((await read(id, "web")).deliveryForm).toBe("OTHER");
    await save(id, "currentApp", { deliveryForm: "TOPICAL" });
    expect((await read(id, "web")).deliveryForm).toBe("TOPICAL");
    await save(id, "currentApp", { deliveryForm: "OTHER" });
    expect((await read(id, "web")).deliveryForm).toBe("OTHER");
  });
});

/**
 * A dose somebody typed as "1 Anwendung" before the unit existed counts one
 * unit from the pack. Only a text that says something else is read as the
 * unit; the stored one sent back with every save is not.
 */
describe("a dose typed in words before the unit existed", () => {
  const plan = { windowStart: "08:00", windowEnd: "09:00" };
  const supply = {
    stockUnitsRemaining: 30,
    stockDosesRemaining: 30,
    runwayDays: 30,
  };

  async function createTyped() {
    const { id } = await createCream({
      dose: "1 tube",
      schedules: [{ ...plan, dose: "1 tube" }],
    });
    // What 1.50 stored; a new entry is read as the unit.
    const dose = "1 Anwendung";
    await prisma.medication.update({ where: { id }, data: { dose } });
    await prisma.medicationSchedule.updateMany({
      where: { medicationId: id },
      data: { dose },
    });
    await call(addPack, "POST", PACKS, "web", { id }, { unitsTotal: 30 });
    return id;
  }

  it.each(["web", "currentApp", "olderApp"] as const)(
    "stays as stored when the %s sends it back with a new name",
    async (reader) => {
      const id = await createTyped();
      const shown = await read(id, reader);
      expect(shown).toMatchObject({ dose: "1 Anwendung", ...supply });

      const saved = await save(id, reader, {
        name: "Renamed",
        dose: shown.dose,
        schedules: [{ ...plan, dose: shown.schedules[0].dose }],
      });
      expect(saved.status).toBe(200);
      expect(await read(id, "web")).toMatchObject({
        name: "Renamed",
        dose: "1 Anwendung",
        schedules: [{ dose: "1 Anwendung" }],
        ...supply,
      });
      // The same plan opens no new era.
      expect(
        await prisma.medicationScheduleRevision.count({
          where: { medicationId: id },
        }),
      ).toBe(0);
    },
  );

  it("stays when the wizard saves its whole form", async () => {
    const id = await createTyped();
    const { data } = await call<MedicationDetailSnapshot>(
      readMedication,
      "GET",
      ONE,
      "web",
      { id },
    );
    const form = hydrateWizardPayload(snapshotToWizardPayload(data), "UTC");
    const body = buildCreateBody({ ...form, name: "Renamed" });
    expect(body.dose).toBe("1 Anwendung");
    expect((await save(id, "web", { ...body })).status).toBe(200);
    expect(await read(id, "web")).toMatchObject({
      name: "Renamed",
      dose: "1 Anwendung",
      ...supply,
    });
  });

  it("is read as the unit once the text changes", async () => {
    const id = await createTyped();
    await save(id, "web", {
      dose: "2 Anwendungen",
      schedules: [{ ...plan, dose: "3 Anwendungen" }],
    });
    expect(await read(id, "web")).toMatchObject({
      dose: "2 applications",
      schedules: [{ dose: "3 applications" }],
      stockUnitsRemaining: null,
    });
  });

  it("is the same medication to a CSV file that names it so", async () => {
    await createTyped();
    const { id: userId } = await prisma.user.findFirstOrThrow();
    const report = await importMedicationsCsv({
      userId,
      tz: "UTC",
      stream: textToStream("name,dose,times\nTest cream,1 Anwendung,08:00"),
      maxBytes: 10_000,
      query: medicationsCsvQuerySchema.parse({
        name: "0",
        dose: "1",
        times: "2",
        dryRun: "0",
      }),
    });
    expect(report).toMatchObject({ inserted: 0, duplicates: 1 });
  });
});

describe("the archived plans", () => {
  it("word the dose for an older app", async () => {
    const { id } = await createCream();
    await save(id, "web", {
      schedules: [{ windowStart: "20:00", windowEnd: "21:00" }],
    });
    const doses = async (reader: Reader) =>
      (
        await call<{ revisions: { entries: { dose: string }[] }[] }>(
          readEras,
          "GET",
          "/api/medications/{id}/schedule-revisions",
          reader,
          { id },
        )
      ).data.revisions.flatMap((era) => era.entries.map((entry) => entry.dose));
    expect(await doses("olderApp")).toEqual(["2\u00a0Anwendungen"]);
    for (const reader of ["web", "currentApp"] as const) {
      expect(await doses(reader)).toEqual(["2 applications"]);
    }
  });
});

describe("the supply of a medication dosed in applications", () => {
  it("claims nothing it does not know, before and after a dose", async () => {
    const { id } = await createCream();
    const added = await call<Pack>(
      addPack,
      "POST",
      PACKS,
      "web",
      { id },
      {
        unitsTotal: 30,
        containerType: "OTHER",
      },
    );
    expect(added.data).toMatchObject({ unitsTotal: 30, unitsRemaining: null });

    const taken = await call(
      recordIntake,
      "POST",
      "/api/medications/{id}/intake",
      "web",
      { id },
      { takenAt: new Date().toISOString() },
    );
    expect(taken.status).toBeLessThan(300);

    // Nothing was taken from the pack; it is open from here on.
    const row = await prisma.medicationInventoryItem.findFirstOrThrow({
      where: { medicationId: id },
    });
    expect(Number(row.unitsRemaining)).toBe(30);
    expect(row.state).toBe("IN_USE");

    for (const reader of ["web", "currentApp", "olderApp"] as const) {
      for (const med of [await read(id, reader), await listed(reader)]) {
        expect(med).toMatchObject({
          stockUnitsRemaining: null,
          stockDosesRemaining: null,
          runwayDays: null,
        });
      }
      expect(await packs(id, reader)).toMatchObject({
        summary: null,
        items: [
          {
            state: "IN_USE",
            unitsTotal: reader === "olderApp" ? null : 30,
            unitsRemaining: null,
          },
        ],
      });
    }
  });

  it("knows a pack that was marked as used up", async () => {
    const { id } = await createCream();
    const { data: pack } = await call<Pack>(
      addPack,
      "POST",
      PACKS,
      "web",
      { id },
      { unitsTotal: 30 },
    );
    const edited = await call<Pack>(
      editPack,
      "PATCH",
      "/api/medications/{id}/inventory/{itemId}",
      "web",
      { id, itemId: pack.id },
      { markAsUsedUp: true },
    );
    expect(edited.data).toMatchObject({ state: "USED_UP", unitsRemaining: 0 });
  });

  it("takes a used-up pack back as a full one, whatever number says so", async () => {
    const { id } = await createCream();
    const { data: pack } = await call<Pack>(
      addPack,
      "POST",
      PACKS,
      "web",
      { id },
      { unitsTotal: 30 },
    );
    const patch = (body: Record<string, unknown>) =>
      call<Pack>(
        editPack,
        "PATCH",
        "/api/medications/{id}/inventory/{itemId}",
        "currentApp",
        { id, itemId: pack.id },
        body,
      );
    await patch({ markAsUsedUp: true });
    expect((await patch({ unitsRemaining: 1 })).data).toMatchObject({
      state: "ACTIVE",
      unitsRemaining: null,
    });
    // Once the dose counts, that 1 must not read as one gram left.
    await save(id, "web", { dose: "2 g", unitsPerDose: 2 });
    expect(await read(id, "web")).toMatchObject({
      stockUnitsRemaining: 30,
      stockDosesRemaining: 15,
      runwayDays: 15,
    });
    const dispatch = vi.fn();
    await runMedicationLowStockTick(prisma, new Date(), { dispatch });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("asks for the contents of a pack recorded without any", async () => {
    const { id } = await createCream();
    const { data: pack } = await call<Pack>(
      addPack,
      "POST",
      PACKS,
      "web",
      { id },
      { containerType: "OTHER" },
    );
    expect(pack).toMatchObject({
      state: "ACTIVE",
      unitsTotal: null,
      unitsRemaining: null,
    });
    const patch = (body: Record<string, unknown>) =>
      call<Pack>(
        editPack,
        "PATCH",
        "/api/medications/{id}/inventory/{itemId}",
        "web",
        { id, itemId: pack.id },
        body,
      );
    // Used up and taken back, still of unknown contents.
    expect((await patch({ markAsUsedUp: true })).data).toMatchObject({
      state: "USED_UP",
      unitsRemaining: 0,
    });
    expect((await patch({ unitsRemaining: 1 })).data).toMatchObject({
      state: "ACTIVE",
      unitsTotal: null,
      unitsRemaining: null,
    });

    // Now the dose counts: nobody said how much is in the pack.
    await save(id, "web", { dose: "2 g", unitsPerDose: 2 });
    expect(await packs(id, "web")).toMatchObject({
      summary: null,
      items: [{ state: "ACTIVE", unitsTotal: null, unitsRemaining: null }],
    });
    const unknown = {
      stockUnitsRemaining: null,
      stockDosesRemaining: null,
      runwayDays: null,
    };
    expect(await read(id, "web")).toMatchObject(unknown);
    expect(await listed("web")).toMatchObject(unknown);
    const dispatch = vi.fn();
    await runMedicationLowStockTick(prisma, new Date(), { dispatch });
    expect(dispatch).not.toHaveBeenCalled();

    // Said once, it counts like any other pack.
    expect((await patch({ unitsRemaining: 20 })).data).toMatchObject({
      unitsTotal: 20,
      unitsRemaining: 20,
    });
    expect(await read(id, "web")).toMatchObject({
      stockUnitsRemaining: 20,
      stockDosesRemaining: 10,
    });
  });

  it("wants the contents of a pack that is counted", async () => {
    const { id } = await createCream({ dose: "2 g" });
    const res = await call(addPack, "POST", PACKS, "web", { id }, {});
    expect(res.status).toBe(422);
  });

  it("counts again once the dose names an amount", async () => {
    const { id } = await createCream();
    await call(addPack, "POST", PACKS, "web", { id }, { unitsTotal: 30 });
    await save(id, "web", { dose: "2 g", unitsPerDose: 2 });
    expect(await read(id, "web")).toMatchObject({
      stockUnitsRemaining: 30,
      stockDosesRemaining: 15,
      runwayDays: 15,
    });
  });
});

describe("the other reads with the dose in them", () => {
  it.each([
    ["the emergency card", readCard, "/api/emergency-card"],
    ["the overview", readOverview, "/api/insights/comprehensive"],
  ] as const)("%s words it for an older app", async (_name, handler, route) => {
    await createCream();
    const seen = async (reader: Reader) =>
      JSON.stringify((await call<unknown>(handler, "GET", route, reader)).data);
    expect(await seen("olderApp")).toContain('"dose":"1\u00a0Anwendung"');
    for (const reader of ["web", "currentApp"] as const) {
      expect(await seen(reader)).toContain('"dose":"1 applications"');
    }
  });
});

describe("the FHIR export read back in", () => {
  it.each(["TOPICAL", "ORAL"])("keeps %s", async (deliveryForm) => {
    await createCream({ deliveryForm });
    const owner = await prisma.user.findFirstOrThrow();
    const now = new Date();
    const data = await collectDoctorReportData(
      owner.id,
      { start: new Date(now.getTime() - 7 * 864e5), end: now, days: 7 },
      selectionFromLeaves(["MEDICATION_LIST"]),
    );
    const statement = buildFhirDocumentBundle(data, {
      insuranceNumber: null,
    })
      .entry.map((entry) => entry.resource)
      .find((resource) => resource.resourceType === "MedicationStatement");
    const { id: userId } = await makeUser({ timezone: "UTC" });
    const outcome = await importRecordResource({
      userId,
      issuer: "https://fhir.example",
      type: "MedicationStatement",
      resource: JSON.parse(JSON.stringify(statement)),
      now,
      tz: "UTC",
    });
    expect(outcome.status).toBe("imported");
    const row = await prisma.medication.findFirstOrThrow({ where: { userId } });
    expect(row.dose).toBe("1 applications");
    expect(shownDeliveryForm(row)).toBe(deliveryForm);
  });
});
