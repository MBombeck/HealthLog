/**
 * A plan counted from the last dose, one date of it missed and a later one
 * answered. The answer closes the missed date: nothing asks for it any more and
 * the history keeps it as missed. An answer that still names it, from a page
 * left open or an old reminder, is the answer of that date, whatever way it
 * comes in, and reaches no dose of another plan.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { namedDoseOf } from "@/lib/telegram-dose-button";
import { answerDoseSkip } from "@/lib/telegram-dose-skip";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";

import { callRoute } from "../kit/call-route";
import {
  at,
  clockOf,
  daily,
  fromLast,
  later,
  naming,
  run,
  start,
  type Journey,
  type Plan,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

const TZ = "Europe/Berlin";
const prisma = getPrismaClient();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});

interface Case {
  is: string;
  plans: Plan[];
  taken: string[];
  missed: string;
  /** The later date, and when it was skipped. */
  skip: [named: string, when: string];
  /** When the answer to the missed date comes. */
  when: string;
  /** The dose of the other plan that stays open. */
  open: string;
}

const NOON = [fromLast(3, "12:00"), daily("08:00", "20:00")];
const NIGHT = [fromLast(3, "03:45"), daily("11:45", "23:45")];

const CASES: Case[] = [
  {
    is: "the tablet of that morning open too",
    plans: NOON,
    taken: ["1 12:00", ...run("08:00", 1, 6), ...run("20:00", 1, 7), "8 08:00"],
    missed: "4 12:00",
    skip: ["7 12:00", "7 12:03"],
    when: "8 19:35",
    open: "8 20:00",
  },
  {
    is: "the tablet of that morning taken",
    plans: NOON,
    taken: ["1 12:00", ...run("08:00", 1, 8), ...run("20:00", 1, 7)],
    missed: "4 12:00",
    skip: ["7 12:00", "7 12:03"],
    when: "8 19:35",
    open: "8 20:00",
  },
  {
    is: "at night, the tablet before it open too",
    plans: NIGHT,
    taken: ["1 03:45", ...run("11:45", 1, 6), ...run("23:45", 1, 5)],
    missed: "4 03:45",
    skip: ["7 03:45", "7 03:48"],
    when: "7 23:20",
    open: "7 23:45",
  },
];

/** The answers recorded, as "slot taken moment" or "slot skipped". */
async function recorded(j: Journey) {
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: {
      medicationId: j.medicationId,
      deletedAt: null,
      OR: [{ takenAt: { not: null } }, { skipped: true }],
    },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
  });
  return rows.map(({ scheduledFor, takenAt }) =>
    takenAt
      ? `${clockOf(scheduledFor)} taken ${clockOf(takenAt)}`
      : `${clockOf(scheduledFor)} skipped`,
  );
}

type Way = (j: Journey, when: string, named: string) => Promise<string>;

const page =
  (body: (when: string, named: string) => Record<string, unknown>): Way =>
  async (j, when, named) => {
    const res = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id: j.medicationId },
      auth: j.auth,
      body: body(when, named),
    });
    return res.status < 300
      ? "stored"
      : String((res.body as { meta?: { errorCode?: string } }).meta?.errorCode);
  };

const batch =
  (body: (when: string, named: string) => Record<string, unknown>): Way =>
  async (j, when, named) => {
    const res = await callRoute(bulkPOST, {
      method: "POST",
      route: "/api/medications/intake/bulk",
      auth: j.auth,
      body: {
        entries: [
          {
            medicationId: j.medicationId,
            idempotencyKey: `answer-${when}`,
            ...body(when, named),
          },
        ],
      },
    });
    const [entry] = (
      res.data as { entries: Array<{ status: string; reason?: string }> }
    ).entries;
    return entry!.status === "skipped" ? entry!.reason! : "stored";
  };

const iso = (clock: string) => at(clock).toISOString();
const tap = (named: string) => ({
  chatId: "7777",
  messageId: 1,
  dose: namedDoseOf(at(named), TZ),
});

/** The lock screen and the app's queue post to the batch. */
const TAKES: Record<string, Way> = {
  page: page((when, named) => ({
    skipped: false,
    takenAt: iso(when),
    scheduledFor: iso(named),
  })),
  "web form": page((when, named) => ({
    skipped: false,
    takenAt: iso(when),
    forceSlotInstant: iso(named),
  })),
  batch: batch((when, named) => ({
    skipped: false,
    takenAt: iso(when),
    scheduledFor: iso(named),
  })),
  "batch, pinned": batch((when, named) => ({
    skipped: false,
    takenAt: iso(when),
    scheduledFor: iso(named),
    forceSlotInstant: iso(named),
  })),
  "Telegram button": async (j, _, named) => {
    const res = await markMedicationTaken(
      j.user.id,
      j.medicationId,
      "telegram:taken",
      "en",
      TZ,
      tap(named),
    );
    return res.ok ? "stored" : "refused";
  },
};

const SKIPS: Record<string, Way> = {
  page: page((_, named) => ({ skipped: true, scheduledFor: iso(named) })),
  batch: batch((_, named) => ({ skipped: true, scheduledFor: iso(named) })),
  "Telegram button": async (j, _, named) => {
    const { reply, done } = await answerDoseSkip({
      user: { id: j.user.id, timezone: TZ },
      locale: "en",
      medicationId: j.medicationId,
      tap: tap(named),
    });
    return done ? "stored" : reply;
  },
};

describe.each(CASES)("$is", ({ plans, taken, missed, skip, when, open }) => {
  const journey = async () => {
    const before = taken.filter((clock) => at(clock) < at(skip[1]));
    const j = await start(plans, before);
    await j.skip(skip[1], skip[0]);
    for (const clock of taken.filter((c) => at(c) > at(skip[1]))) {
      await j.take("page", clock, clock);
    }
    return j;
  };

  it("the later answer closes the missed date", async () => {
    const j = await journey();
    expect(await recorded(j)).toContain(`${skip[0]} skipped`);
    for (const now of [when, "9 09:00"]) {
      const asked = await j.asked(now);
      expect(naming(asked, missed), now).toEqual([]);
      expect(naming(asked, skip[0]), now).toEqual([]);
    }
    const { rows } = await j.history(when);
    const row = rows.find((r) => r.kind === "slot" && clockOf(r.at) === missed);
    expect(row?.status).toBe("missed");
  });

  it.each(Object.entries(TAKES))("taken by its name, %s", async (_, way) => {
    const j = await journey();
    const before = await recorded(j);
    vi.setSystemTime(at(when));
    expect(await way(j, when, missed)).toBe("stored");
    expect((await recorded(j)).filter((row) => !before.includes(row))).toEqual([
      `${missed} taken ${when}`,
    ]);
    const asked = await j.asked(when);
    expect(naming(asked, open)).toContain("today");
    expect(naming(asked, missed)).toEqual([]);
    const { rows } = await j.history(when);
    expect(
      rows.filter((r) => r.intake && clockOf(r.intake.takenAt) === when),
    ).toHaveLength(1);
  });

  it.each(Object.entries(SKIPS))("skipped by its name, %s", async (_, way) => {
    const j = await journey();
    const before = await recorded(j);
    vi.setSystemTime(at(when));
    expect(await way(j, when, missed)).toBe("stored");
    expect((await recorded(j)).filter((row) => !before.includes(row))).toEqual([
      `${missed} skipped`,
    ]);
    const asked = await j.asked(when);
    expect(naming(asked, open)).toContain("today");
    expect(naming(asked, missed)).toEqual([]);
    expect(naming(asked, skip[0])).toEqual([]);
  });
});

it("the only plan: the later date skipped by its name closes both", async () => {
  const j = await start([fromLast(3, "12:00")], ["1 12:00"]);
  await j.skip("7 12:03", "7 12:00");
  expect(await recorded(j)).toContain("7 12:00 skipped");
  for (const now of ["7 12:10", "8 19:35", "9 09:00"]) {
    const asked = await j.asked(now);
    expect(naming(asked, "4 12:00"), now).toEqual([]);
    expect(naming(asked, "7 12:00"), now).toEqual([]);
  }
});

it.each([
  ["weekly, the only plan", [fromLast(7, "12:00")], 7],
  ["every three days, the only plan", [fromLast(3, "12:00")], 3],
  ["beside a daily plan", [fromLast(7, "12:00"), daily("08:00")], 7],
] as Array<[string, Plan[], number]>)(
  "past dates entered in one evening, %s",
  async (_, plans, days) => {
    const j = await start(plans, []);
    const dates = [0, 1, 2, 3].map((n) => `${1 + n * days} 12:00`);
    const evening = `${2 + 3 * days} 21:0`;
    vi.setSystemTime(at(`${evening}0`));
    await TAKES.page!(j, dates[0]!, dates[0]!);
    await TAKES.page!(j, dates[1]!, dates[1]!);
    await j.skip(`${evening}0`, dates[2]!);
    await j.skip(`${evening}1`, dates[3]!);
    expect(await recorded(j)).toEqual([
      `${dates[0]} taken ${dates[0]}`,
      `${dates[1]} taken ${dates[1]}`,
      `${dates[2]} skipped`,
      `${dates[3]} skipped`,
    ]);
    const asked = await j.asked(`${evening}5`);
    for (const date of dates) expect(naming(asked, date), date).toEqual([]);
  },
);

describe("the next dose counts from the time a passed date was taken at", () => {
  const due = async (j: Journey, clock: string) =>
    naming(await j.asked(`${clock} 12:10`), `${clock} 12:00`).includes("list");

  it.each(Object.entries(TAKES))("taken today, %s", async (_, way) => {
    const j = await start(NOON, ["1 12:00", ...run("08:00", 1, 11)]);
    await j.skip("7 12:03", "7 12:00");
    vi.setSystemTime(at("8 19:35"));
    await way(j, "8 19:35", "4 12:00");
    expect(await due(j, "10")).toBe(false);
    expect(await due(j, "11")).toBe(true);
  });

  it.each(Object.entries(TAKES).filter(([way]) => way !== "Telegram button"))(
    "entered later with its own time, %s",
    async (_, way) => {
      const j = await start(NOON, ["1 12:00", ...run("08:00", 1, 13)]);
      await j.skip("7 12:03", "7 12:00");
      await j.take("page", "10 12:03", "10 12:00");
      vi.setSystemTime(at("11 19:35"));
      await way(j, "4 12:10", "4 12:00");
      expect(await recorded(j)).toContain("4 12:00 taken 4 12:10");
      expect(await due(j, "11")).toBe(false);
      expect(await due(j, "13")).toBe(true);
    },
  );
});

describe.each([
  ["weekly, the only plan", [fromLast(7, "08:00")], 7],
  ["every three days, the only plan", [fromLast(3, "08:00")], 3],
  ["beside a daily plan", [fromLast(7, "08:00"), daily("09:00")], 7],
] as Array<[string, Plan[], number]>)(
  "the last of the dates is today's, %s",
  (_, plans, days) => {
    const dates = [0, 1, 2, 3].map((n) => `${1 + n * days} 08:00`);
    const evening = `${1 + 3 * days} 20:10`;
    const both = [`${dates[2]} skipped`, `${dates[3]} skipped`];
    const begin = async () => {
      const j = await start(plans, dates.slice(0, 2));
      vi.setSystemTime(at(evening));
      return j;
    };
    const closed = async (j: Journey) => {
      const rows = (await recorded(j)).filter((row) => row.endsWith("skipped"));
      expect(rows).toEqual(both);
      const asked = await j.asked(later(evening, 5));
      for (const date of dates) expect(naming(asked, date), date).toEqual([]);
    };

    it("two skips within a minute, one after the other", async () => {
      const j = await begin();
      await j.skip(evening, dates[2]!);
      await j.skip(evening, dates[3]!);
      await closed(j);
    });

    it("two skips in one request", async () => {
      const j = await begin();
      const res = await callRoute(bulkPOST, {
        method: "POST",
        route: "/api/medications/intake/bulk",
        auth: j.auth,
        body: {
          entries: dates.slice(2).map((date) => ({
            medicationId: j.medicationId,
            idempotencyKey: `skip-${date}`,
            skipped: true,
            scheduledFor: iso(date),
          })),
        },
      });
      expect(res.status).toBe(200);
      await closed(j);
    });

    it("the same skip sent twice stays one", async () => {
      const j = await begin();
      await j.skip(evening, dates[2]!);
      await j.skip(evening, dates[2]!);
      expect(await recorded(j)).toContain(both[0]);
      expect(await recorded(j)).not.toContain(both[1]);
    });
  },
);
