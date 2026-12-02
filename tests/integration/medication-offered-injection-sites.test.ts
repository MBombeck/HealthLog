/**
 * #1784 — the medication reads publish the injection sites a picker offers,
 * resolved on the server: the medication's allowed sites (every site when it
 * names none) minus the account's exclusion, and nothing for a medication
 * that does not track its sites. The list and the detail answer the same, a
 * change to the exclusion reaches the cached list, and a site the medication
 * offers is accepted on the intake while one it does not offer is refused.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";
import { DAY_MS, TZ, perMedPost } from "./medication-dose-state-fixtures";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => undefined,
}));
vi.mock("next/headers", async () =>
  (await import("./medication-dose-state-fixtures")).nextHeadersMock(),
);

type Plain = (r: NextRequest) => Promise<Response>;
type WithId = (
  r: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) => Promise<Response>;

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

async function setup() {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: "offered-sites",
      email: "offered-sites@example.test",
      role: "USER",
      timezone: TZ,
      globalExcludedInjectionSites: ["THIGH_LEFT"],
    },
  });
  const session = await prisma.session.create({
    data: { userId: user.id, expiresAt: new Date(Date.now() + DAY_MS) },
  });
  cookieJar.set("healthlog_session", session.id);
  const make = (
    name: string,
    data: {
      deliveryForm: "INJECTION" | "ORAL";
      trackInjectionSites: boolean;
      allowedInjectionSites: (
        "THIGH_LEFT" | "THIGH_RIGHT" | "ABDOMEN_LEFT" | "UPPER_ARM_LEFT"
      )[];
    },
  ) =>
    prisma.medication.create({
      data: { userId: user.id, name, dose: "1 mg", active: true, ...data },
    });
  const restricted = await make("Restricted", {
    deliveryForm: "INJECTION",
    trackInjectionSites: true,
    allowedInjectionSites: ["THIGH_LEFT", "THIGH_RIGHT", "ABDOMEN_LEFT"],
  });
  const unrestricted = await make("Unrestricted", {
    deliveryForm: "INJECTION",
    trackInjectionSites: true,
    allowedInjectionSites: [],
  });
  const untracked = await make("Untracked", {
    deliveryForm: "INJECTION",
    trackInjectionSites: false,
    allowedInjectionSites: ["UPPER_ARM_LEFT"],
  });
  const oral = await make("Oral", {
    deliveryForm: "ORAL",
    trackInjectionSites: true,
    allowedInjectionSites: [],
  });
  return { user, restricted, unrestricted, untracked, oral };
}

async function readList(): Promise<
  Array<{ id: string; offeredInjectionSites: string[] }>
> {
  const { GET } = await import("@/app/api/medications/route");
  const res = await (GET as unknown as Plain)(
    new NextRequest("http://localhost/api/medications"),
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: never }).data;
}

async function readDetail(id: string): Promise<string[]> {
  const { GET } = await import("@/app/api/medications/[id]/route");
  const res = await (GET as unknown as WithId)(
    new NextRequest(`http://localhost/api/medications/${id}`),
    { params: Promise.resolve({ id }) },
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: { offeredInjectionSites: string[] } })
    .data.offeredInjectionSites;
}

const ALL_BUT_THIGH_LEFT = [
  "ABDOMEN_LEFT",
  "ABDOMEN_RIGHT",
  "ABDOMEN_UPPER_LEFT",
  "ABDOMEN_UPPER_RIGHT",
  "THIGH_RIGHT",
  "UPPER_ARM_LEFT",
  "UPPER_ARM_RIGHT",
];

describe("offeredInjectionSites on the medication reads (#1784)", () => {
  it("publishes the resolved set on the list and the detail alike", async () => {
    const { restricted, unrestricted, untracked, oral } = await setup();
    const byId = new Map(
      (await readList()).map((m) => [m.id, m.offeredInjectionSites]),
    );
    // Allowed sites minus the account exclusion, in canonical order.
    expect(byId.get(restricted.id)).toEqual(["ABDOMEN_LEFT", "THIGH_RIGHT"]);
    // No per-medication choice: every site but the excluded one.
    expect(byId.get(unrestricted.id)).toEqual(ALL_BUT_THIGH_LEFT);
    // Not tracking, or not an injection: nothing to offer.
    expect(byId.get(untracked.id)).toEqual([]);
    expect(byId.get(oral.id)).toEqual([]);

    expect(await readDetail(restricted.id)).toEqual([
      "ABDOMEN_LEFT",
      "THIGH_RIGHT",
    ]);
    expect(await readDetail(unrestricted.id)).toEqual(ALL_BUT_THIGH_LEFT);
    expect(await readDetail(untracked.id)).toEqual([]);
  });

  it("follows a change to the account exclusion through the cached list", async () => {
    const { restricted } = await setup();
    await readList(); // warm the list cache
    const { PATCH } =
      await import("@/app/api/auth/me/injection-site-prefs/route");
    const res = await (PATCH as unknown as Plain)(
      new NextRequest("http://localhost/api/auth/me/injection-site-prefs", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ globalExcludedInjectionSites: ["THIGH_RIGHT"] }),
      }),
    );
    expect(res.status).toBe(200);
    const listed = (await readList()).find((m) => m.id === restricted.id);
    expect(listed?.offeredInjectionSites).toEqual([
      "ABDOMEN_LEFT",
      "THIGH_LEFT",
    ]);
  });

  it("accepts an offered site on the intake and refuses one it does not offer", async () => {
    const { restricted } = await setup();
    const prisma = getPrismaClient();
    const refused = await perMedPost(restricted.id, {
      skipped: false,
      takenAt: new Date().toISOString(),
      injectionSite: "UPPER_ARM_LEFT",
    });
    expect(refused.status).toBe(422);
    const accepted = await perMedPost(restricted.id, {
      skipped: false,
      takenAt: new Date().toISOString(),
      injectionSite: "THIGH_RIGHT",
    });
    expect(accepted.status).toBe(201);
    const { id } = ((await accepted.json()) as { data: { id: string } }).data;
    const row = await prisma.medicationIntakeEvent.findUnique({
      where: { id },
      select: { injectionSite: true },
    });
    expect(row?.injectionSite).toBe("THIGH_RIGHT");
  });
});
