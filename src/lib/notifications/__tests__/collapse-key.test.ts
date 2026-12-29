import { describe, expect, it } from "vitest";

import { collapseKey } from "@/lib/notifications/collapse-key";
import { EVENT_TYPES, type EventType } from "@/lib/notifications/types";

const key = (
  eventType: EventType,
  metadata: Record<string, unknown> = {},
  over: { recordUserId?: string; discreet?: boolean; message?: string } = {},
) => collapseKey({ eventType, metadata, message: "m", ...over });

describe("collapseKey", () => {
  it.each<[EventType, string, unknown, unknown]>([
    ["MEDICATION_LOW_STOCK", "medicationId", "med-1", "med-2"],
    ["MEASUREMENT_REMINDER", "reminderId", "rem-1", "rem-2"],
    ["MEASUREMENT_REMINDER", "treatmentSeriesId", "ts-1", "ts-2"],
    ["BACKUP_HEALTH", "signal", "weekly_copy", "database_dump"],
    ["SYSTEM_ALERT", "queue", "a", "b"],
    ["SYSTEM_ALERT", "integration", "withings", "oura"],
    ["SYSTEM_ALERT", "url", "/illness/a", "/illness/b"],
    ["SEIZURE_CLUSTER", "eventId", "e1", "e2"],
    ["SHARED_RECORD_INTAKE", "medicationId", "med-1", "med-2"],
  ])("%s keeps two alerts apart by %s", (event, field, one, two) => {
    expect(key(event, { [field]: one })).not.toBe(key(event, { [field]: two }));
    // The same subject again replaces: a problem, then its recovery.
    expect(key(event, { [field]: one, kind: "problem" })).toBe(
      key(event, { [field]: one, kind: "recovered" }),
    );
  });

  it("keeps the records a guardian looks after, and the events of one medication, apart", () => {
    const low = { medicationId: "med-1" };
    expect(key("MEDICATION_LOW_STOCK", low, { recordUserId: "a" })).not.toBe(
      key("MEDICATION_LOW_STOCK", low, { recordUserId: "b" }),
    );
    expect(key("MEDICATION_LOW_STOCK", low)).not.toBe(
      key("SHARED_RECORD_INTAKE", low),
    );
  });

  it("lets every security alert stand", () => {
    const meta = { securityKind: "new_device" };
    expect(key("SECURITY_ALERT", meta, { message: "from Berlin" })).not.toBe(
      key("SECURITY_ALERT", meta, { message: "from Rome" }),
    );
  });

  it("keeps an event without a subject under its type, and says nothing when discreet", () => {
    expect(key("MOOD_REMINDER", { localDate: "2026-06-15" })).toBe(
      "MOOD_REMINDER",
    );
    expect(key("CYCLE_PERIOD_SOON", { eventId: "x" }, { discreet: true })).toBe(
      "REMINDER",
    );
  });

  it("fits Apple's 64 bytes for every event type", () => {
    for (const event of EVENT_TYPES) {
      const value = key(event, { medicationId: "m" }, { recordUserId: "r" });
      expect(Buffer.byteLength(value)).toBeLessThanOrEqual(64);
    }
  });
});
