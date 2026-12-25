/**
 * Creams (#2278): a medication on the skin, dosed in applications.
 *
 * Three readers of one record: the web, an app that says it knows the names,
 * and an app released before them, which gets words it can show and may save
 * the medication without losing either name.
 */
import { beforeEach, describe, expect, it } from "vitest";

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
        dose: "1\u00a0Anwendung(en)",
        schedules: [{ dose: "2\u00a0Anwendung(en)" }],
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
