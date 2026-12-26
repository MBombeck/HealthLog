/**
 * The report's emergency sheet says "Not recorded" only where nothing is
 * stored.
 *
 * It used to filter for SEVERE allergies and print "Not recorded" for the
 * rest, for a leaf the person had not chosen, for a chronic condition written
 * in the medical history while only the episodes were chosen, and for a text
 * that did not decrypt. Every subset of the four leaves is walked here, over
 * a full record, an empty one and an unreadable one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { rows, prismaMock } = vi.hoisted(() => {
  const rows: Record<string, unknown[]> = {};
  const model = (name: string) => ({
    findMany: () => Promise.resolve(rows[name] ?? []),
    findUnique: () => Promise.resolve(rows[name]?.[0] ?? null),
  });
  return {
    rows,
    prismaMock: new Proxy({}, { get: (_t, prop: string) => model(prop) }),
  };
});
vi.mock("@/lib/db", () => ({ prisma: prismaMock }));
vi.mock("@/lib/ai/coach/bytes-codec", () => ({
  decryptFromBytes: (payload: Uint8Array) => {
    const text = Buffer.from(payload).toString("utf8");
    if (text === "broken") throw new Error("decrypt failed");
    return text;
  },
}));

import { resolveReportGate } from "@/lib/doctor-report/selection-gate";
import { emergencySheet } from "@/lib/doctor-report/emergency-sheet";
import { loadReportEmergency } from "@/lib/doctor-report/emergency";
import { emergencyCardRows } from "@/lib/emergency-card/rows";
import { loadEmergencyCard } from "@/lib/emergency-card/card-data";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { MODULE_KEYS, type ModuleKey } from "@/lib/modules/registry";
import type { ReportLeafId } from "@/lib/report-selection/catalogue";
import { selectionFromLeaves } from "@/lib/report-selection/selection";

const NOW = new Date("2026-05-03T12:00:00.000Z");
const { t } = getServerTranslator("en");
const NOT_RECORDED = "Not recorded";
const UNREADABLE = "Stored value could not be read";

const bytes = (text: string) => new Uint8Array(Buffer.from(text, "utf8"));

const LEAVES = [
  "ALLERGIES",
  "MEDICATION_LIST",
  "ILLNESS_EPISODES",
  "ANAMNESIS",
] as const satisfies readonly ReportLeafId[];

const SUBSETS: ReportLeafId[][] = Array.from({ length: 16 }, (_, mask) =>
  LEAVES.filter((_leaf, i) => mask & (1 << i)),
);

function gate(leaves: readonly ReportLeafId[], off: readonly string[] = []) {
  return resolveReportGate(
    selectionFromLeaves(["EMERGENCY", ...leaves]),
    Object.fromEntries(
      MODULE_KEYS.map((key) => [key, !off.includes(key)]),
    ) as Record<ModuleKey, boolean>,
  );
}

async function sheet(
  leaves: readonly ReportLeafId[],
  off: readonly string[] = [],
): Promise<Map<string, string>> {
  const view = await loadReportEmergency(
    "u1",
    "Europe/Berlin",
    gate(leaves, off),
    NOW,
  );
  if (!view) throw new Error("no emergency sheet");
  return new Map(
    emergencySheet(view, t, "en").rows.map((row) => [row.label, row.value]),
  );
}

function profile(conditions: string | null, implants: string | null = null) {
  return [
    {
      emergencyBloodType: "O_NEG",
      organDonorStatus: null,
      advanceDirectiveStatus: null,
      emergencyContactsEncrypted: null,
      emergencyImplantsEncrypted: implants && bytes(implants),
      emergencyNoteEncrypted: null,
      conditionsEncrypted: conditions && bytes(conditions),
    },
  ];
}

beforeEach(() => {
  for (const key of Object.keys(rows)) delete rows[key];
  rows.userHealthProfile = profile("Hypothyroidism");
  rows.allergy = [
    // No severity stated, which is how the form leaves it.
    { substance: "Penicillin", severity: null, reactionEncrypted: null },
  ];
  rows.medication = [{ id: "m1", name: "Ramipril", dose: "5 mg" }];
  rows.illnessEpisode = [{ id: "e1", label: "Asthma" }];
});

describe("the emergency sheet over every selection of its other leaves", () => {
  it.each(SUBSETS.map((leaves) => [leaves.join(" + ") || "none", leaves]))(
    "full record: %s",
    async (_name, leaves) => {
      const chosen = new Set(leaves as ReportLeafId[]);
      const rowsShown = await sheet(leaves as ReportLeafId[]);
      expect(rowsShown.get("Allergies")).toBe(
        chosen.has("ALLERGIES") ? "Penicillin" : undefined,
      );
      expect(rowsShown.get("Current medications")?.replace(/\s/g, " ")).toBe(
        chosen.has("MEDICATION_LIST") ? "Ramipril 5 mg" : undefined,
      );
      const conditions = [
        ...(chosen.has("ILLNESS_EPISODES") ? ["Asthma"] : []),
        // The written history is its own release: never on the sheet without
        // its own leaf.
        ...(chosen.has("ANAMNESIS") ? ["Hypothyroidism"] : []),
      ];
      expect(rowsShown.get("Chronic conditions")).toBe(
        conditions.length > 0 ? conditions.join("; ") : undefined,
      );
    },
  );

  it.each(SUBSETS.map((leaves) => [leaves.join(" + ") || "none", leaves]))(
    "empty record: %s",
    async (_name, leaves) => {
      rows.allergy = [];
      rows.medication = [];
      rows.illnessEpisode = [];
      rows.userHealthProfile = profile(null);
      const chosen = new Set(leaves as ReportLeafId[]);
      const rowsShown = await sheet(leaves as ReportLeafId[]);
      expect(rowsShown.get("Allergies")).toBe(
        chosen.has("ALLERGIES") ? NOT_RECORDED : undefined,
      );
      expect(rowsShown.get("Current medications")).toBe(
        chosen.has("MEDICATION_LIST") ? NOT_RECORDED : undefined,
      );
      // Half an answer that came back empty is no answer.
      expect(rowsShown.get("Chronic conditions")).toBe(
        chosen.has("ILLNESS_EPISODES") && chosen.has("ANAMNESIS")
          ? NOT_RECORDED
          : undefined,
      );
    },
  );
});

describe("the emergency sheet never denies what is stored", () => {
  it("names a text that could not be read", async () => {
    rows.userHealthProfile = profile("broken", "broken");
    rows.illnessEpisode = [];
    rows.allergy = [
      {
        substance: "Penicillin",
        severity: "SEVERE",
        reactionEncrypted: bytes("broken"),
      },
    ];
    const shown = await sheet(LEAVES);
    expect(shown.get("Chronic conditions")).toBe(UNREADABLE);
    expect(shown.get("Implants and devices")).toBe(UNREADABLE);
    expect(shown.get("Allergies")).toBe(`Penicillin (severe): ${UNREADABLE}`);
    // Alone, the written history still says so rather than leaving the row out.
    expect((await sheet(["ANAMNESIS"])).get("Chronic conditions")).toBe(
      UNREADABLE,
    );
  });

  it("leaves out an item whose module is switched off", async () => {
    const shown = await sheet(LEAVES, ["medications"]);
    expect(shown.has("Current medications")).toBe(false);
  });

  it("has the card's own rows for the items it carries", async () => {
    const view = await loadReportEmergency("u1", "UTC", gate(LEAVES), NOW);
    const card = await loadEmergencyCard("u1", "2026-05-03");
    const carried = new Set<string>(view!.fields);
    expect(emergencyCardRows(view!, t, "en")).toEqual(
      emergencyCardRows(card, t, "en").filter((row) => carried.has(row.key)),
    );
    expect(emergencySheet(view!, t, "en").asOf).toBe("As of May 3, 2026");
  });
});
