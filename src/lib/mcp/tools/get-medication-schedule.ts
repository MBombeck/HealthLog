import { z } from "zod/v4";
import { isMedicationActiveAt } from "@/lib/medications/medication-active";
import { DOSE_LEDGER_MEDICATION_INCLUDE } from "@/lib/medications/dose-state/ledger";
import {
  loadNextDoses,
  type NextDose,
} from "@/lib/medications/dose-state/next-dose";
import { wireDoseState } from "@/lib/medications/dose-state/resolve";
import { fenceUserText } from "@/lib/ai/coach/data-fence";
import { withUnit } from "@/lib/format/unit-join";

import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { isModuleEnabled } from "@/lib/modules/gate";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import {
  boundLinks,
  linksBySource,
  MEDICATION_LINK_TARGETS,
} from "@/lib/mcp/record-links";
import { MODULE_DISABLED } from "./shared";
import { recordLinkSchema } from "./output-shapes";
import { READ_ONLY_ANNOTATIONS, type McpToolDefinition } from "./types";
import { readMedicationNote } from "@/lib/medications/medication-note";
import { localInstant } from "@/lib/mcp/record-day";

/** A note fenced as user text; no note stays null. */
function fenceOptionalNote(note: string | null): string | null {
  return note ? fenceUserText(note) : null;
}

/**
 * The amount of the next dose; without a next dose, the medication's own. A
 * next dose for another amount that cannot be put in words has none, and says
 * so: the medication's dose would be the wrong one.
 */
function doseFields(next: NextDose | null, own: string | null) {
  const slot = next?.slotDose;
  const count =
    slot && slot.units !== null && slot.unit
      ? withUnit(slot.units, slot.unit)
      : null;
  const dose = slot ? (slot.dose ?? count) : own;
  return {
    dose: dose ? fenceUserText(dose) : null,
    doseUnclear: Boolean(slot) && !dose,
  };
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
        doseUnclear: z.boolean(),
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
    "Fetch when the user's active medications are next due, and which are overdue right now. Reuses the same server-authoritative recurrence engine the medication cards render (an open dose, due or overdue, wins over a future one). Returns one row per active medication: its id (med:<id>, which fetch accepts), name, dose (the amount of the next dose, which can differ by weekday or time of day; without a next dose the medication's own; null with doseUnclear: true when the plan names another amount than usual without saying how much, or two plans disagree: say so and point to the plan, never guess), the person's own note on it (directions such as when to take it relative to food; null when none), next-due time in the user's own time zone with its UTC offset, an overdue flag (the resolver's overdue: past the on-time window), the next dose's resolved state (doseState: upcoming, due, overdue, taken, skipped or missed, with takenLate for a late take; a missed dose taken now still counts, late), an as-needed (PRN) flag, an intakeTracked flag, and its directly linked records (links: conditions, documents and visits, each with an id fetch accepts, a label, a date, and for a document imported from Paperless-ngx or Papra its sourceSystem and sourceId; [] when none; at most 25 with linksTruncated; documents only while the Documents module is on). As-needed medications and medications whose intake tracking is off (intakeTracked: false, kept as a record only) have no due time (nextDueAt: null). Returns { present: false } when no medications are tracked, and { present: false, reason: \"module_disabled\" } when the medications module is switched off.",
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
        include: DOSE_LEDGER_MEDICATION_INCLUDE,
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

    const [nextDoses, linksByMedId] = await Promise.all([
      loadNextDoses({ userId: ctx.userId, userTz, now, medications }),
      linksBySource(
        ctx.userId,
        "medication",
        medications.map((m) => m.id),
        MEDICATION_LINK_TARGETS,
      ),
    ]);

    const rows = medications.map((m) => {
      const next = nextDoses.get(m.id) ?? null;
      const wire = next ? wireDoseState(next.state) : null;
      return {
        id: `med:${m.id}`,
        // The person's own words: fenced as data, as the server
        // instructions promise for medication names.
        name: fenceUserText(m.name),
        // The amount of the dose `nextDueAt` names, else the medication's.
        ...doseFields(next, m.dose),
        // The person's own note (#1371), fenced like the name beside it.
        note: fenceOptionalNote(readMedicationNote(m.noteEncrypted)),
        nextDueAt: next ? localInstant(next.slotInstant, userTz) : null,
        overdue: next?.state === "overdue",
        doseState: wire?.state ?? null,
        takenLate: wire?.takenLate ?? false,
        asNeeded: m.asNeeded,
        intakeTracked: m.trackIntake,
        ...boundLinks(linksByMedId.get(m.id) ?? []),
      };
    });

    annotate({
      action: { name: "mcp.tool.invoked" },
      meta: { tool: "get_medication_schedule", present: true },
    });
    return { present: true, medications: rows };
  },
};
