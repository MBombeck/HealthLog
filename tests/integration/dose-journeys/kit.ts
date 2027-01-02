import { vi } from "vitest";
import { writeFileSync, appendFileSync, mkdirSync } from "node:fs";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import {
  PUT as intakePUT,
  DELETE as intakeDELETE,
} from "@/app/api/medications/[id]/intake/[eventId]/route";
import { PUT as medPUT } from "@/app/api/medications/[id]/route";
import { callRoute } from "../../kit/call-route";
import { makeSession, makeUser } from "../../kit/factories";
import { getPrismaClient } from "../setup";
import { zonedWallClockToUtc } from "@/lib/tz/wall-clock";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedger,
} from "@/lib/medications/dose-state/ledger";
import { GET as listGET } from "@/app/api/medications/route";
import { GET as compGET } from "@/app/api/medications/[id]/compliance/route";
import { readTodayIntakes } from "@/lib/medications/intake-today";
import { openActivityDoses } from "@/lib/push-relay/live-activity";
import { liveActivityEndState } from "@/lib/notifications/live-activity-answered";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { runIntakeAutoSkipPass } from "@/lib/jobs/intake-auto-skip";

const prisma = getPrismaClient();
const OUT = process.cwd() + "/journeys-out";
mkdirSync(OUT, { recursive: true });

export type Plan = {
  key: string;
  time: string | string[];
  every?: number;
  days?: string;
  dose?: string;
  prn?: boolean;
};
export const wire = (p: Plan) => {
  const t = [p.time].flat();
  return {
    windowStart: t[0],
    windowEnd: t[t.length - 1],
    timesOfDay: t,
    ...(p.every && { rollingIntervalDays: p.every }),
    ...(p.days && { rrule: `FREQ=WEEKLY;BYDAY=${p.days}` }),
    ...(p.dose && { dose: p.dose }),
    ...(p.prn && { scheduleType: "PRN" as const }),
  };
};

export class Journey {
  file: string;
  userId = "";
  id = "";
  auth: any;
  plans: Plan[] = [];
  tz = "Europe/Berlin";
  log: string[] = [];
  constructor(public name: string) {
    this.file = `${OUT}/${name.replace(/\W+/g, "-")}.txt`;
    writeFileSync(this.file, `# ${name}\n`);
  }
  w(s: string) {
    appendFileSync(this.file, s + "\n");
  }
  /** "2026-07-08 09:30" local */
  t(s: string) {
    const [d, c] = s.split(" ");
    const [y, m, dd] = d.split("-").map(Number);
    const [h, mi] = c.split(":").map(Number);
    return zonedWallClockToUtc(
      { year: y, month: m, day: dd, hour: h, minute: mi } as any,
      this.tz,
    ) as Date;
  }
  f(d: Date | string | null | undefined) {
    if (!d) return "-";
    return new Date(d)
      .toLocaleString("sv-SE", { timeZone: this.tz })
      .slice(5, 16);
  }
  at(s: string) {
    vi.setSystemTime(this.t(s));
  }
  async start(
    created: string,
    plans: Plan[],
    over: Record<string, unknown> = {},
  ) {
    this.at(created);
    this.plans = plans;
    const user = await makeUser({ timezone: this.tz });
    this.userId = user.id;
    this.auth = await makeSession(user);
    const m = await prisma.medication.create({
      data: {
        userId: user.id,
        name: "M",
        dose: "1",
        createdAt: this.t(created),
        startsOn: new Date(created.slice(0, 10) + "T00:00:00Z"),
        ...over,
        schedules: { create: plans.map(wire) },
      } as any,
    });
    this.id = m.id;
  }
  async labels() {
    const rows = await prisma.medicationSchedule.findMany({
      where: { medicationId: this.id },
    });
    return new Map(
      rows.map((r) => [
        r.id,
        r.rollingIntervalDays
          ? `roll${r.rollingIntervalDays}`
          : r.scheduleType === "PRN"
            ? "prn"
            : `fix${r.timesOfDay[0]}`,
      ]),
    );
  }
  /** take(when, {named|pin|extra, taken}) through the real route */
  async take(
    when: string,
    o: {
      named?: string;
      pin?: string;
      extra?: boolean;
      taken?: string;
      skip?: boolean;
    } = {},
  ) {
    this.at(when);
    const res: any = await callRoute(intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id: this.id },
      auth: this.auth,
      body: {
        skipped: !!o.skip,
        ...(!o.skip && { takenAt: this.t(o.taken ?? when).toISOString() }),
        ...(o.named && { scheduledFor: this.t(o.named).toISOString() }),
        ...(o.pin && { forceSlotInstant: this.t(o.pin).toISOString() }),
        ...(o.extra && { extraDose: true }),
      },
    });
    this.w(
      `${when}  ${o.skip ? "SKIP" : "TAKE"} ${JSON.stringify(o)} -> ${res.status} stored ${this.f(res.data?.scheduledFor)} pin=${res.data?.attributionSource} already=${res.data?.alreadyTaken}${res.status > 299 ? " " + JSON.stringify(res.error ?? res).slice(0, 200) : ""}`,
    );
    return res.data?.id as string;
  }
  async edit(when: string, id: string, body: any) {
    this.at(when);
    const res: any = await callRoute(intakePUT, {
      method: "PUT",
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id: this.id, eventId: id },
      auth: this.auth,
      body,
    });
    this.w(
      `${when}  EDIT ${JSON.stringify(body)} -> ${res.status} stored ${this.f(res.data?.scheduledFor)} ${res.status > 299 ? JSON.stringify(res.error ?? res).slice(0, 200) : ""}`,
    );
    return (res.data?.id ?? id) as string;
  }
  async del(when: string, id: string) {
    this.at(when);
    const res: any = await callRoute(intakeDELETE, {
      method: "DELETE",
      route: "/api/medications/{id}/intake/{eventId}",
      params: { id: this.id, eventId: id },
      auth: this.auth,
    });
    this.w(`${when}  DELETE -> ${res.status}`);
  }
  async med(when: string, body: any, note = "") {
    this.at(when);
    const res: any = await callRoute(medPUT, {
      method: "PUT",
      route: "/api/medications/{id}",
      params: { id: this.id },
      auth: this.auth,
      body,
    });
    this.w(
      `${when}  MED ${note || JSON.stringify(body)} -> ${res.status} ${res.status > 299 ? JSON.stringify(res.error ?? res).slice(0, 300) : ""}`,
    );
  }
  async zone(when: string, tz: string) {
    this.at(when);
    await moveZone(this, tz);
    this.tz = tz;
    this.w(`ZONE ${tz}`);
  }
  async nightly(when: string) {
    this.at(when);
    await (runIntakeAutoSkipPass as any)(prisma);
  }
  /** the surfaces every version has, through routes where there is one */
  async see(when: string, _o: { today?: boolean; tick?: boolean } = {}) {
    this.at(when);
    const now = new Date();
    const { userId, id, tz } = this;
    const lab = await this.labels();
    const rows = await readTodayIntakes({ userId, userTz: tz });
    const today = rows
      .map(
        (r: any) =>
          `${this.f(r.scheduledAt ?? r.scheduledFor).slice(6)}:${r.state ?? r.status}`,
      )
      .join(" ");
    const l: any = await callRoute(
      listGET as any,
      { method: "GET", route: "/api/medications", auth: this.auth } as any,
    );
    const m = (
      Array.isArray(l.data)
        ? l.data
        : (l.data?.medications ?? l.data?.items ?? [])
    ).find((x: any) => x.id === id);
    const c: any = await callRoute(
      compGET as any,
      {
        method: "GET",
        route: "/api/medications/{id}/compliance",
        params: { id },
        auth: this.auth,
      } as any,
    );
    const cd = c.data?.complianceDisplay?.currentDose;
    const medication = await prisma.medication.findUniqueOrThrow({
      where: { id },
      include: DOSE_LEDGER_MEDICATION_INCLUDE,
    });
    const ledger: any = await loadDoseLedger({
      medication,
      userId,
      userTz: tz,
      from: new Date(+now - 40 * 864e5),
      to: now,
      now,
    } as any);
    vi.mocked(dispatchNotification).mockClear();
    await (handleReminderCheck as any)([]);
    const sent = vi
      .mocked(dispatchNotification)
      .mock.calls.filter(([p]: any) => p.metadata.medicationId === id)
      .map(
        ([p]: any) =>
          `${lab.get(p.metadata.scheduleId)}@${this.f(p.metadata.scheduledAt)}:${p.metadata.phase}`,
      )
      .join(" ");
    const r = {
      list: `${l.status} ${this.f(m?.nextDueAt)}`,
      card: cd ? `${this.f(cd.targetAt)}:${cd.state ?? cd.status}` : "none",
      today,
      missed: ledger.rows
        .filter((x: any) => x.kind === "slot" && x.status === "missed")
        .map((x: any) => this.f(x.at))
        .join(" "),
      extra: ledger.rows
        .filter((x: any) => x.kind === "ad_hoc")
        .map((x: any) => this.f(x.at))
        .join(" "),
      adh: c.data?.compliance30
        ? `${c.data.compliance30.taken}/${c.data.compliance30.missed}/${c.data.compliance30.skipped}`
        : `? ${c.status}`,
      sent,
    };
    this.w(
      `${when}  SEE\n` +
        Object.entries(r)
          .map(([k, v]) => `      ${k.padEnd(7)}${v}`)
          .join("\n"),
    );
    return r;
  }
  async lock(when: string, slot: string) {
    this.at(when);
    const e = await liveActivityEndState(this.userId, {
      medicationId: this.id,
      slotInstant: this.t(slot),
    } as any);
    this.w(`${when}  LOCK ${slot} -> ${e ? "ENDED" : "stays"}`);
  }
}

/** Changes the zone the way the clients do, through the route, and files the audit row at the journey's time. */
export async function moveZone(j: { userId: string; auth: any }, tz: string) {
  const { PUT } = await import("@/app/api/auth/me/timezone/route");
  const { callRoute: call } = await import("../../kit/call-route");
  if (
    (await prisma.user.findUnique({ where: { id: j.userId } }))?.timezone === tz
  )
    return;
  const now = new Date();
  const res: any = await call(
    PUT as any,
    {
      method: "PUT",
      route: "/api/auth/me/timezone",
      auth: j.auth,
      body: { timezone: tz },
    } as any,
  );
  if (res.status !== 200) throw new Error(`zone ${res.status}`);
  const row = await prisma.auditLog.findFirst({
    where: { userId: j.userId, action: "user.timezone.update" },
    orderBy: { createdAt: "desc" },
  });
  if (!row) throw new Error("no audit row");
  await prisma.auditLog.update({
    where: { id: row.id },
    data: { createdAt: now },
  });
}
