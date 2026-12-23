import { z } from "zod/v4";
import { isMedicationActiveAt } from "@/lib/medications/medication-active";
import { resolveDosesAt } from "@/lib/medications/dose-state/today";
import { wireDoseState } from "@/lib/medications/dose-state/resolve";
import { fenceUserText } from "@/lib/ai/coach/data-fence";
import { medicationWindow } from "@/lib/medications/course-window";

import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { isModuleEnabled } from "@/lib/modules/gate";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { loadAutoTakeRollingAnchors } from "@/lib/medications/auto-take";
import {
  computeDisplayDue,
  OVERDUE_LOOKBACK_MS,
  toResolvedSlotMark,
  type ResolvedSlotMark,
} from "@/lib/medications/scheduling/next-due";
import { dueSchedules } from "@/lib/medications/intake-tracking";
import { liveEraStartsByMedication } from "@/lib/medications/scheduling/live-era";
import {
  boundLinks,
  linksBySource,
  MEDICATION_LINK_TARGETS,
} from "@/lib/mcp/record-links";
import { MODULE_DISABLED } from "./shared";
import { recordLinkSchema } from "./output-shapes";
import { READ_ONLY_ANNOTATIONS, type McpToolDefinition } from "./types";
import { MEDICATION_SCHEDULE_ORDER } from "@/lib/medications/read-order";
import { readMedicationNote } from "@/lib/medications/medication-note";
import { localInstant } from "@/lib/mcp/record-day";

/** A note fenced as user text; no note stays null. */
function fenceOptionalNote(note: string | null): string | null {
  return note ? fenceUserText(note) : null;
}

// ── Operational reads (not Coach snapshot domains) ──────────────────
// These answer "what should I do / why is my data stale" rather than "what
// are my figures". They are NOT in the Coach data inventory (which enumerates
// metric domains); each is a thin façade over an existing server-authoritative
// engine — the medication recurrence engine, the integration-status ledger,
// and the persisted Vorsorge reminder due dates — and never recomputes.

/** Output schema for `get_medication_schedule` — per-medication next-due. */
const getMedicationScheduleOutput: z.ZodRawShape = {
  present: z.boolean(),
  reason: z.string().optional(),
  medications: z
    .array(
      z.object({
        // `med:<id>`, the id `fetch` accepts.
        id: z.string(),
        name: z.string(),
        dose: z.string().nullable(),
        note: z.string().nullable(),
        nextDueAt: z.string().nullable(),
        overdue: z.boolean(),
        // The next dose's resolved state (`dose-state/resolve.ts`), the same
        // value the app's today list and card show.
        doseState: z
          .enum(["upcoming", "due", "overdue", "taken", "skipped", "missed"])
          .nullable(),
        takenLate: z.boolean(),
        asNeeded: z.boolean(),
        intakeTracked: z.boolean(),
        links: z.array(recordLinkSchema),
        linksTruncated: z.boolean(),
      }),
    )
    .optional(),
};

export const getMedicationScheduleTool: McpToolDefinition = {
  name: "get_medication_schedule",
  title: "Get the medication schedule",
  description:
    "Fetch when the user's active medications are next due, and which are overdue right now. Reuses the same server-authoritative recurrence engine the medication cards render (an open dose, due or overdue, wins over a future one). Returns one row per active medication: its id (med:<id>, which fetch accepts), name, dose, the person's own note on it (directions such as when to take it relative to food; null when none), next-due time in the user's own time zone with its UTC offset, an overdue flag (the resolver's overdue: past the on-time window), the next dose's resolved state (doseState: upcoming, due, overdue, taken, skipped or missed, with takenLate for a late take; a missed dose taken now still counts, late), an as-needed (PRN) flag, an intakeTracked flag, and its directly linked records (links: conditions, documents and visits, each with an id fetch accepts, a label, a date, and for a document imported from Paperless-ngx or Papra its sourceSystem and sourceId; [] when none; at most 25 with linksTruncated; documents only while the Documents module is on). As-needed medications and medications whose intake tracking is off (intakeTracked: false, kept as a record only) have no due time (nextDueAt: null). Returns { present: false } when no medications are tracked, and { present: false, reason: \"module_disabled\" } when the medications module is switched off.",
  inputShape: {},
  annotations: READ_ONLY_ANNOTATIONS,
  outputShape: getMedicationScheduleOutput,
  async run(ctx) {
    if (!(await isModuleEnabled(ctx.userId, "medications"))) {
      annotate({
        action: { name: "mcp.tool.invoked" },
        meta: {
          tool: "get_medication_schedule",
          present: false,
          refused: "module_disabled",
        },
      });
      return MODULE_DISABLED;
    }
    const now = new Date();
    const [user, switchedOn] = await Promise.all([
      prisma.user.findUnique({
        where: { id: ctx.userId },
        select: { timezone: true },
      }),
      prisma.medication.findMany({
        where: { userId: ctx.userId, active: true },
        include: { schedules: { orderBy: MEDICATION_SCHEDULE_ORDER } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      }),
    ]);
    const userTz = user?.timezone || DEFAULT_TIMEZONE;
    // #1952 — a course whose end date has passed is not an active medication.
    const medications = switchedOn.filter((m) =>
      isMedicationActiveAt(m, now, userTz),
    );

    if (medications.length === 0) {
      annotate({
        action: { name: "mcp.tool.invoked" },
        meta: { tool: "get_medication_schedule", present: false },
      });
      return { present: false };
    }

    // Same feeder reads + horizon the medications list route / dashboard
    // builder use, so the open-overdue detection matches the in-app cards.
    const resolvedWindowStart = new Date(now.getTime() - OVERDUE_LOOKBACK_MS);
    const resolvedWindowEnd = new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000);
    const [latestIntakes, resolvedEvents, eraFloors] = await Promise.all([
      prisma.medicationIntakeEvent.groupBy({
        by: ["medicationId"],
        where: {
          userId: ctx.userId,
          deletedAt: null,
          skipped: false,
          takenAt: { not: null },
        },
        _max: { takenAt: true },
      }),
      prisma.medicationIntakeEvent.findMany({
        where: {
          userId: ctx.userId,
          deletedAt: null,
          scheduledFor: { gte: resolvedWindowStart, lte: resolvedWindowEnd },
          OR: [
            { takenAt: { not: null } },
            { skipped: true },
            { autoMissed: true },
          ],
        },
        select: { medicationId: true, scheduledFor: true, takenAt: true },
      }),
      prisma.medicationScheduleRevision.groupBy({
        by: ["medicationId"],
        where: {
          medication: { userId: ctx.userId },
          supersededByRevisionId: null,
        },
        _max: { validUntil: true },
      }),
    ]);

    const lastTakenAtByMedId = new Map<string, Date | null>(
      latestIntakes.map((e) => [e.medicationId, e._max.takenAt]),
    );
    const resolvedSlotsByMedId = new Map<string, ResolvedSlotMark[]>();
    for (const e of resolvedEvents) {
      const mark = toResolvedSlotMark(e);
      const list = resolvedSlotsByMedId.get(e.medicationId);
      if (list) list.push(mark);
      else resolvedSlotsByMedId.set(e.medicationId, [mark]);
    }
    // The live era start per medication (see `live-era.ts`).
    const eraStartByMedId = liveEraStartsByMedication(eraFloors);

    // Under auto-take a rolling cadence stands where the job
    // will record next (see `auto-take.ts`).
    const [engineLastIntakeAt, linksByMedId] = await Promise.all([
      loadAutoTakeRollingAnchors(prisma, {
        userId: ctx.userId,
        medicationIds: medications
          .filter((m) => m.autoMarkTaken)
          .map((m) => m.id),
        now,
        userTz,
        lastIntakeAt: (id) => lastTakenAtByMedId.get(id) ?? null,
      }),
      linksBySource(
        ctx.userId,
        "medication",
        medications.map((m) => m.id),
        MEDICATION_LINK_TARGETS,
      ),
    ]);

    const rows = medications.map((m) => {
      const display = computeDisplayDue({
        medication: {
          id: m.id,
          ...medicationWindow(m),
          oneShot: m.oneShot,
          createdAt: m.createdAt,
        },
        // #1033: nothing is due on a medication with intake
        // tracking off.
        schedules: dueSchedules(m),
        now,
        userTz,
        lastIntakeAt: engineLastIntakeAt(m.id),
        resolvedSlots: resolvedSlotsByMedId.get(m.id) ?? [],
        eraStart: eraStartByMedId.get(m.id) ?? null,
      });
      return {
        id: `med:${m.id}`,
        // The person's own words: fenced as data, as the server
        // instructions promise for medication names.
        name: fenceUserText(m.name),
        dose: m.dose === null ? null : fenceUserText(m.dose),
        // The person's own note (#1371), fenced like the name beside it.
        note: fenceOptionalNote(readMedicationNote(m.noteEncrypted)),
        nextDueAt: display ? display.at.toISOString() : null,
        overdue: display ? display.overdue : false,
        asNeeded: m.asNeeded,
        intakeTracked: m.trackIntake,
        ...boundLinks(linksByMedId.get(m.id) ?? []),
      };
    });

    // The next dose's resolved state, from each medication's dose ledger.
    const nextDue = new Map<string, Date>();
    medications.forEach((m, i) => {
      const at = rows[i].nextDueAt;
      if (at) nextDue.set(m.id, new Date(at));
    });
    const states = await resolveDosesAt({
      userId: ctx.userId,
      userTz,
      at: nextDue,
      now,
    });
    const withState = rows.map((row, i) => {
      const resolved = states.get(medications[i].id);
      const wire = resolved ? wireDoseState(resolved.state) : null;
      return {
        ...row,
        nextDueAt: row.nextDueAt ? localInstant(row.nextDueAt, userTz) : null,
        doseState: wire?.state ?? null,
        takenLate: wire?.takenLate ?? false,
      };
    });

    annotate({
      action: { name: "mcp.tool.invoked" },
      meta: { tool: "get_medication_schedule", present: true },
    });
    return { present: true, medications: withState };
  },
};
