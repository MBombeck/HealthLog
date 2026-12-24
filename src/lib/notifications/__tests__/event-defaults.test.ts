/**
 * One answer to "what does an event do on a channel with no stored row".
 *
 * The dispatcher and the `/notifications` matrix used to answer it apart: the
 * dispatcher derived the mood reminder from the reminder card, the matrix read
 * the constant table, and an account receiving the reminder saw it switched
 * off. Both now read `event-defaults.ts`; this file pins what it answers and
 * that nothing on the client keeps its own copy of the table.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: { user: { findUnique: vi.fn() }, device: { findFirst: vi.fn() } },
}));

import { prisma } from "@/lib/db";
import { walkSourceFiles } from "@/__tests__/helpers/source-files";
import { EVENT_DEFAULT_ENABLED, EVENT_TYPES } from "@/lib/notifications/types";
import {
  eventDefaultFor,
  eventDefaultsFor,
  resolveEventDefault,
  resolveEventDefaults,
} from "../event-defaults";
import { preferenceCellEnabled } from "../event-default-rule";

const findUnique = vi.mocked(prisma.user.findUnique);
const findDevice = vi.mocked(prisma.device.findFirst);

type UserRow = Awaited<ReturnType<typeof prisma.user.findUnique>>;
type DeviceRow = Awaited<ReturnType<typeof prisma.device.findFirst>>;
const account = (row: object) => row as UserRow;

const ON = { moodReminderEnabled: true, phoneRemindsItself: true };
const OFF = { moodReminderEnabled: false, phoneRemindsItself: false };

beforeEach(() => {
  findUnique.mockReset();
  findDevice.mockReset().mockResolvedValue(null);
});

describe("eventDefaultsFor", () => {
  it("follows the reminder card for the mood reminder", () => {
    expect(eventDefaultsFor(ON).MOOD_REMINDER).toBe(true);
    expect(eventDefaultsFor(OFF).MOOD_REMINDER).toBe(false);
  });

  it("follows a phone that keeps its own reminders for a dose recorded elsewhere", () => {
    expect(eventDefaultsFor(ON).MEDICATION_INTAKE_RECORDED).toBe(true);
    expect(eventDefaultsFor(OFF).MEDICATION_INTAKE_RECORDED).toBe(false);
  });

  it("answers every other event from the constant table", () => {
    const map = eventDefaultsFor(ON);
    for (const eventType of EVENT_TYPES) {
      if (eventType === "MOOD_REMINDER") continue;
      if (eventType === "MEDICATION_INTAKE_RECORDED") continue;
      expect(map[eventType], eventType).toBe(EVENT_DEFAULT_ENABLED[eventType]);
    }
  });

  it("covers every event the server knows", () => {
    expect(Object.keys(eventDefaultsFor(OFF)).sort()).toEqual(
      [...EVENT_TYPES].sort(),
    );
  });

  it("keeps the opt-out default for an event it does not know", () => {
    expect(eventDefaultFor("NOT_AN_EVENT", OFF)).toBe(true);
  });
});

describe("the account reads", () => {
  it("the map and the dispatcher's per-event answer agree", async () => {
    findUnique.mockResolvedValue({ moodReminderEnabled: true } as never);
    const map = await resolveEventDefaults("u1");
    for (const eventType of EVENT_TYPES) {
      expect(await resolveEventDefault("u1", eventType), eventType).toBe(
        map[eventType],
      );
    }
  });

  it.each([
    ["the account-wide switch", { medication: { clientManaged: true } }, null],
    ["one device's own choice", null, { id: "d1" }],
  ])(
    "shows the confirmation of a dose recorded elsewhere as on through %s",
    async (_, notificationPrefs, device) => {
      findUnique.mockResolvedValue(account({ notificationPrefs }));
      findDevice.mockResolvedValue(device as DeviceRow);
      const map = await resolveEventDefaults("u1");
      expect(map.MEDICATION_INTAKE_RECORDED).toBe(true);
    },
  );

  it("reads the account only for an event whose default follows it", async () => {
    await resolveEventDefault("u1", "MEDICATION_REMINDER");
    expect(findUnique).not.toHaveBeenCalled();
    findUnique.mockResolvedValue({ moodReminderEnabled: false } as never);
    expect(await resolveEventDefault("u1", "MOOD_REMINDER")).toBe(false);
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findDevice).not.toHaveBeenCalled();
  });
});

describe("no client keeps a copy of the table", () => {
  it("nothing under src/app or src/components imports EVENT_DEFAULT_ENABLED", () => {
    const root = join(process.cwd(), "src");
    const offenders: string[] = [];
    for (const dir of ["app", "components"]) {
      // The floor makes a walk that found nothing fail instead of passing.
      for (const rel of walkSourceFiles(join(root, dir), { floor: 300 })) {
        if (rel.includes("__tests__/")) continue;
        const text = readFileSync(join(root, dir, rel), "utf8");
        if (text.includes("EVENT_DEFAULT_ENABLED")) {
          offenders.push(`${dir}/${rel}`);
        }
      }
    }
    // The same matcher has to find the server modules that do hold the
    // table, or an empty offender list proves nothing about the matcher.
    const serverHolders = walkSourceFiles(join(root, "lib"), { floor: 300 })
      .filter((rel) => !rel.includes("__tests__/"))
      .filter((rel) =>
        readFileSync(join(root, "lib", rel), "utf8").includes(
          "EVENT_DEFAULT_ENABLED",
        ),
      );
    expect(serverHolders.length).toBeGreaterThan(1);
    expect(offenders).toEqual([]);
  });
});

describe("the matrix cell on a payload without eventDefaults", () => {
  it("falls back to the shared rule, not to everything off", () => {
    // A response cached by a build before the field carries preferences
    // only. Reading an absent map as false drew every default-on event as
    // off until the next refetch.
    const cached = { preferences: [] };
    const onByDefault = EVENT_TYPES.filter(
      (type) => eventDefaultFor(type, OFF) === true,
    );
    expect(onByDefault.length).toBeGreaterThan(0);
    for (const type of onByDefault) {
      expect(preferenceCellEnabled(cached, "c1", type), type).toBe(true);
    }
    // The mood reminder follows a setting the screen does not hold.
    expect(preferenceCellEnabled(cached, "c1", "MOOD_REMINDER")).toBe(false);
  });

  it("still prefers a stored row, then the server's map", () => {
    const data = {
      preferences: [
        { channelId: "c1", eventType: "MOOD_REMINDER", enabled: true },
      ],
      eventDefaults: { MEDICATION_REMINDER: false },
    };
    expect(preferenceCellEnabled(data, "c1", "MOOD_REMINDER")).toBe(true);
    expect(preferenceCellEnabled(data, "c2", "MEDICATION_REMINDER")).toBe(
      false,
    );
  });
});
