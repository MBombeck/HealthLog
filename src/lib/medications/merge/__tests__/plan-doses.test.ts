import { describe, expect, it } from "vitest";

import { planDoses, type DoseRow, type SlotBinder } from "../plan-doses";

const TZ = "UTC";
const at = (time: string, day = "2026-12-01") => new Date(`${day}T${time}:00Z`);

let n = 0;
function row(over: Partial<DoseRow>): DoseRow {
  n += 1;
  return {
    id: `row-${String(n).padStart(3, "0")}`,
    userId: "u",
    medicationId: "m",
    scheduledFor: over.takenAt ?? at("08:00"),
    takenAt: null,
    skipped: false,
    autoMissed: false,
    autoRecorded: false,
    attributionSource: "AUTO",
    takenVia: null,
    source: "WEB",
    injectionSite: null,
    doseTaken: null,
    externalId: null,
    idempotencyKey: null,
    inventoryConsumption: null,
    syncVersion: 0,
    createdAt: at("08:00"),
    updatedAt: at("08:00"),
    deletedAt: null,
    appleHealthDeletedAt: null,
    ...over,
  } as DoseRow;
}

const apple = (takenAt: Date, over: Partial<DoseRow> = {}) =>
  row({
    takenAt,
    takenVia: "APPLE_HEALTH",
    source: "APPLE_HEALTH",
    externalId: `hk-${n}`,
    ...over,
  });

/** Every take of a day belongs to its 08:00 dose. */
const daily: SlotBinder = {
  bindTake: (takenAt) => ({
    slot: new Date(`${takenAt.toISOString().slice(0, 10)}T08:00:00Z`),
    attributionSource: "AUTO",
  }),
  bindSkip: (scheduledFor) => scheduledFor,
};
/** An as-needed medication. */
const unplanned: SlotBinder = {
  bindTake: () => ({ slot: null, attributionSource: "AUTO" }),
  bindSkip: () => null,
};

const plan = (from: DoseRow[], onto: DoseRow[], binder = daily) =>
  planDoses({ from, onto, binder, userTz: TZ });

describe("planDoses", () => {
  it("moves a dose only Apple Health has onto its slot", () => {
    const dose = apple(at("08:20"));
    expect(plan([dose], [])).toEqual([
      expect.objectContaining({
        kind: "moved",
        row: dose,
        scheduledFor: at("08:00"),
        takenAt: at("08:20"),
        replaces: null,
      }),
    ]);
  });

  it("keeps a dose recorded on both sides once, and joins its Health id", () => {
    const own = row({
      scheduledFor: at("08:00"),
      takenAt: at("08:03"),
      takenVia: "WEB",
    });
    const [step] = plan([apple(at("08:05"))], [own]);
    expect(step).toMatchObject({ kind: "joined", onto: own, attach: true });
  });

  it("keeps two doses beyond five minutes two", () => {
    const own = row({
      scheduledFor: at("08:00"),
      takenAt: at("08:03"),
      takenVia: "WEB",
    });
    const [step] = plan([apple(at("08:30"))], [own]);
    expect(step).toMatchObject({ kind: "moved", replaces: null });
    expect(step).toMatchObject({ scheduledFor: at("08:30") });
  });

  it("matches one recorded dose with one Apple Health dose only", () => {
    const own = row({ takenAt: at("12:00"), takenVia: "WEB" });
    const kinds = plan(
      [apple(at("12:01")), apple(at("12:02"))],
      [own],
      unplanned,
    ).map((step) => step.kind);
    expect(kinds).toEqual(["joined", "moved"]);
  });

  it("takes the place of an open, a missed and an automatic row", () => {
    for (const held of [
      row({}),
      row({ autoMissed: true, skipped: true }),
      row({
        scheduledFor: at("08:00"),
        takenAt: at("08:00"),
        autoRecorded: true,
      }),
    ]) {
      expect(plan([apple(at("08:20"))], [held])).toEqual([
        expect.objectContaining({ kind: "moved", replaces: held }),
      ]);
    }
  });

  it("keeps a recorded skip on the medication that stays", () => {
    const taken = row({
      scheduledFor: at("08:00"),
      takenAt: at("08:03"),
      takenVia: "WEB",
    });
    const skip = row({ skipped: true, scheduledFor: at("08:00") });
    expect(plan([skip], [taken])).toEqual([
      {
        kind: "joined",
        row: skip,
        onto: taken,
        attach: false,
        fill: { doseTaken: null, injectionSite: null },
      },
    ]);
  });

  it("leaves open and missed rows behind", () => {
    expect(
      plan([row({}), row({ skipped: true, autoMissed: true })], []),
    ).toEqual([]);
  });

  it("never puts two doses on one instant", () => {
    const steps = plan(
      [apple(at("12:00")), apple(at("12:00"))],
      [row({ scheduledFor: at("12:00") })],
      unplanned,
    );
    const instants = steps.map(
      (s) => s.kind === "moved" && s.scheduledFor.getTime(),
    );
    expect(instants).toEqual([
      at("12:00").getTime() + 1,
      at("12:00").getTime() + 2,
    ]);
  });
});
