/**
 * A signed card states a lab reading as one number in one unit. An older row
 * can still be stored in another unit than its marker's; the card then carries
 * the converted number with the marker's unit and band, or, when the pair does
 * not convert, the row's own number and unit without that band. It never puts
 * the marker's unit beside the stored number. All data invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  labResult: { findMany: vi.fn() },
  vaccinationRecord: { findMany: vi.fn() },
  biomarkerUnit: { findMany: vi.fn() },
}));
vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("../signing-key", () => ({
  getActiveSigningKey: vi.fn(async () => ({ kid: "test-key" })),
  publishedJwks: vi.fn(async () => ({ keys: [] })),
}));
vi.mock("../jws", () => ({
  signHealthCardJws: vi.fn((payload: unknown) => JSON.stringify(payload)),
  verifyHealthCardJws: vi.fn(() => true),
}));
vi.mock("../qr", () => ({ healthCardQrStrings: vi.fn(() => []) }));

import { issueHealthCard } from "../issue";

const GLUCOSE = {
  id: "bm_glu",
  name: "Fasting glucose",
  unit: "mmol/L",
  lowerBound: 3.9,
  upperBound: 5.6,
  panel: null,
  analyteKey: "fasting-glucose",
};

function reading(overrides: Record<string, unknown> = {}) {
  return {
    analyte: "Glucose",
    panel: null,
    value: 95,
    valueText: null,
    unit: "mg/dL",
    // The band stamped on the row when it was written.
    referenceLow: 70,
    referenceHigh: 100,
    sourceReferenceLow: null,
    sourceReferenceHigh: null,
    sourceReferenceText: null,
    sourceValue: null,
    sourceUnit: null,
    biomarkerId: GLUCOSE.id,
    biomarker: GLUCOSE,
    takenAt: new Date("2026-03-02T08:00:00.000Z"),
    ...overrides,
  };
}

interface Quantity {
  value: number;
  unit?: string;
}
interface Observation {
  resourceType: string;
  valueQuantity: Quantity;
  referenceRange?: { low?: Quantity; high?: Quantity }[];
}

async function signedReading(row: Record<string, unknown>) {
  db.labResult.findMany.mockResolvedValue([row]);
  const outcome = await issueHealthCard({
    userId: "u1",
    iss: "https://health.example.org",
    labResultIds: ["lr_1"],
    vaccinationIds: [],
  });
  if (!outcome.ok) throw new Error(outcome.reason);
  const payload = JSON.parse(outcome.jws) as {
    vc: {
      credentialSubject: {
        fhirBundle: { entry: { resource: Observation }[] };
      };
    };
  };
  return payload.vc.credentialSubject.fhirBundle.entry
    .map((e) => e.resource)
    .find((r) => r.resourceType === "Observation")!;
}

beforeEach(() => {
  db.user.findUnique.mockResolvedValue({
    fullName: "Test Person",
    displayName: null,
    dateOfBirth: null,
  });
  db.biomarkerUnit.findMany.mockReset().mockResolvedValue([]);
});

describe("a lab reading on a signed health card", () => {
  it("is converted when it is stored in another unit than its marker's", async () => {
    const observation = await signedReading(reading());
    expect(observation.valueQuantity.unit).toBe("mmol/L");
    expect(observation.valueQuantity.value).toBeCloseTo(5.27, 2);
    expect(observation.referenceRange?.[0]).toMatchObject({
      low: { value: 3.9, unit: "mmol/L" },
      high: { value: 5.6, unit: "mmol/L" },
    });
  });

  it("is converted by the factor the person gave the marker's own unit", async () => {
    db.biomarkerUnit.findMany.mockResolvedValue([
      { biomarkerId: GLUCOSE.id, unit: "house units", factor: 0.1 },
    ]);
    const observation = await signedReading(
      reading({ value: 50, unit: "house units" }),
    );
    expect(observation.valueQuantity).toMatchObject({
      value: 5,
      unit: "mmol/L",
    });
  });

  it("keeps its own number and unit, without the marker's band, when it does not convert", async () => {
    const observation = await signedReading(reading({ unit: "IU/L" }));
    expect(observation.valueQuantity).toMatchObject({
      value: 95,
      unit: "IU/L",
    });
    expect(observation.referenceRange).toBeUndefined();
  });

  it("is judged by the marker's current band when the units agree", async () => {
    const observation = await signedReading(
      reading({ value: 5.2, unit: "mmol/l" }),
    );
    expect(observation.valueQuantity.value).toBe(5.2);
    expect(observation.referenceRange?.[0].high?.value).toBe(5.6);
    // Nothing to convert, so the person's own units are not read.
    expect(db.biomarkerUnit.findMany).not.toHaveBeenCalled();
  });
});
