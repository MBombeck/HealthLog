/**
 * v1.15.18 — traceable dose-history read endpoint (spec B; audit deliverable).
 *
 *   GET /api/medications/[id]/dose-history?from=&to=
 *     → the full per-slot ledger for the medication over [from, to]: every
 *       expected slot with a status (taken on-time / taken late / skipped /
 *       missed / upcoming) plus every off-schedule intake tagged ad-hoc.
 *
 * This is the read-model the medication "Verlauf" tab renders. It is built
 * from the SAME shared band minter + `reconstructDoseHistory` that the
 * compliance % and the write/edit attribution consume, so the history view and
 * the rate can never contradict each other. Additive (a new GET) → iOS-safe.
 *
 * Ownership-scoped via `assertMedicationOwnership` against the record the
 * request resolves (a guardian or a delegate reads the owner's ledger);
 * rate-limited per actor; reads only
 * `deletedAt: null` rows.
 */
import { NextRequest } from "next/server";
import { z } from "zod/v4";

import { prisma } from "@/lib/db";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { apiError, apiSuccess, returnAllZodIssues } from "@/lib/api-response";
import { checkRateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";
import { assertMedicationOwnership } from "@/lib/medications/route-guards";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { isoDateTime } from "@/lib/validations/datetime";
import {
  slotDoseOf,
  slotDosesAt,
  slotDosesOf,
} from "@/lib/medications/scheduling/slot-dose";
import { withRollingTakes } from "@/lib/medications/rolling-takes";
import type { SlotDose } from "@/lib/medications/slot-dose-text";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import {
  doseInstantsOfBand,
  resolveDoseState,
  resolveLedgerSlot,
  wireDoseState,
  type WireDoseState,
} from "@/lib/medications/dose-state/resolve";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedger,
} from "@/lib/medications/dose-state/ledger";
import {
  openDosesFor,
  rowsWithOpenDoses,
  stillOpenRow,
} from "@/lib/medications/dose-state/open-doses";
import { OVERDUE_LOOKBACK_MS } from "@/lib/medications/scheduling/next-due";

type RouteParams = { params: Promise<{ id: string }> };

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_WINDOW_DAYS = 366;

// Match the glp1 POST / bulk-delete cap so a caller can't pin the per-request
// band expansion. 60/min/user is generous for a hand-driven history view.
const RATE_LIMIT = 60;
const RATE_WINDOW_MS = 60_000;

const querySchema = z
  .object({
    from: isoDateTime()
      .transform((s) => new Date(s))
      .optional(),
    to: isoDateTime()
      .transform((s) => new Date(s))
      .optional(),
    earlierSlots: z.enum(["true", "false"]).optional(),
  })
  .refine((q) => !q.from || !q.to || q.to.getTime() >= q.from.getTime(), {
    message: "`to` must be on or after `from`",
    path: ["to"],
  });

/** The serialised shape the Verlauf tab consumes (instants as ISO strings). */
interface SerializedDoseHistoryRow {
  kind: "slot" | "ad_hoc";
  at: string;
  timeOfDay: string | null;
  status: DoseHistoryRow["status"];
  /**
   * The slot's resolved dose state (`dose-state/resolve.ts`) in the published
   * vocabulary, so an open slot reads upcoming, due or overdue the way the
   * card and the today list say it. Null on an ad-hoc row.
   */
  state: WireDoseState | null;
  /** True for a take after the on-time window (`state` is then `taken`). */
  takenLate: boolean;
  /**
   * The amount the slot is for (`scheduling/slot-dose.ts`). Null on an ad-hoc
   * row and for an answered dose; an older missed one has a hint at most.
   */
  slotDose: SlotDose | null;
  /** The last instant the slot's dose can be taken; with `earlierSlots`. */
  missedAfter?: string;
  /** v1.15.20 — slot served by a deliberate user pin ("zugeordnet"). */
  pinned?: boolean;
  /** v1.15.20 — due-context for an ad-hoc take: the nearest slot it could
   * belong to (preferring an unserved one), so the UI can show "fällig
   * gewesen" and offer the pin when `filled` is false. */
  nearestSlot?: { at: string; timeOfDay: string; filled: boolean };
  intake: {
    id: string | null;
    scheduledFor: string;
    takenAt: string | null;
    skipped: boolean;
    autoMissed: boolean;
    /** v1.42.2 — recorded automatically (`autoMarkTaken`). */
    autoRecorded: boolean;
    /** v1.16.4 — per-intake dose override; null = configured dose. */
    doseTaken: string | null;
    /** v1.32.8 (iOS #64) — how the dose was recorded; null on legacy rows. */
    source: "WEB" | "API" | "REMINDER" | "IMPORT" | "APPLE_HEALTH" | null;
  } | null;
}

/** One ledger row for the wire, with its resolved state beside it. */
function serializeRow(
  row: DoseHistoryRow,
  wire: { state: WireDoseState | null; takenLate: boolean },
  slotDose: SlotDose | null,
  missedAfter: Date | undefined,
): SerializedDoseHistoryRow {
  return {
    kind: row.kind,
    at: row.at.toISOString(),
    timeOfDay: row.timeOfDay,
    // An ad-hoc row without a take is a skip or a miss that sits on no slot.
    // Clients read `ad_hoc` as an extra dose taken.
    status:
      row.status === "ad_hoc" && row.intake && !row.intake.takenAt
        ? row.intake.skipped
          ? "skipped"
          : "missed"
        : row.status,
    state: wire.state,
    takenLate: wire.takenLate,
    slotDose,
    ...(missedAfter && { missedAfter: missedAfter.toISOString() }),
    ...(row.pinned && { pinned: true }),
    ...(row.nearestSlot && {
      nearestSlot: {
        at: row.nearestSlot.at.toISOString(),
        timeOfDay: row.nearestSlot.timeOfDay,
        filled: row.nearestSlot.filled,
      },
    }),
    intake: row.intake
      ? {
          id: row.intake.id ?? null,
          scheduledFor: row.intake.scheduledFor.toISOString(),
          takenAt: row.intake.takenAt?.toISOString() ?? null,
          skipped: row.intake.skipped,
          autoMissed: row.intake.autoMissed ?? false,
          doseTaken: row.intake.takenAt ? (row.intake.doseTaken ?? null) : null,
          source: row.intake.source ?? null,
          autoRecorded: row.intake.autoRecorded ?? false,
        }
      : null,
  };
}

export const GET = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user, actor } = await requireRecordAuth("read", "medications");

    const { id } = await params;
    const guard = await assertMedicationOwnership(id, user.id);
    if (guard) return guard;

    const rl = await checkRateLimit(
      `medication-dose-history:${actor.id}`,
      RATE_LIMIT,
      RATE_WINDOW_MS,
    );
    if (!rl.allowed) {
      return apiError("Too many requests", 429, {
        headers: rateLimitHeaders(rl),
      });
    }

    const parsed = querySchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams),
    );
    if (!parsed.success) {
      return returnAllZodIssues(parsed.error, 422);
    }

    const now = new Date();
    const userTz = user.timezone || DEFAULT_TIMEZONE;

    const medication = await prisma.medication.findUnique({
      where: { id },
      include: DOSE_LEDGER_MEDICATION_INCLUDE,
    });
    if (!medication) {
      return apiError("Medication not found", 404);
    }

    // Resolve the window. Default to the trailing 90 days and cap the span
    // so a pathological `from=1970` can't expand a year-plus of bands. `to`
    // defaults to `now`.
    const to = parsed.data.to ?? now;
    const requestedFrom =
      parsed.data.from ?? new Date(to.getTime() - 90 * DAY_MS);
    const spanFloor = new Date(to.getTime() - MAX_WINDOW_DAYS * DAY_MS);
    // The window the caller asked for, capped only by the span limit. Both
    // recorded doses and minted slots use it: a dose logged for a slot
    // before the medication was added (created at 16:20, the 14:00 dose
    // recorded afterwards) is a real record and must meet its slot, or it
    // reads as an off-schedule take due at the next slot (#1028). Slots
    // before the creation that no recorded dose claims stay out of the
    // ledger: `reconstructDoseHistory` receives the creation instant as the
    // floor of expected slots, so pre-existence days never read as missed.
    const from = new Date(
      Math.max(requestedFrom.getTime(), spanFloor.getTime()),
    );

    const withEarlier = parsed.data.earlierSlots === "true";
    const read = { medication, userId: user.id, userTz, to, now };
    const [ledger, wider] = await Promise.all([
      loadDoseLedger({ ...read, from }),
      withEarlier
        ? loadDoseLedger({
            ...read,
            from: new Date(from.getTime() - OVERDUE_LOOKBACK_MS),
          })
        : null,
    ]);
    const { horizon, family, bands } = ledger;
    const rows = rowsWithOpenDoses(ledger, medication, { from, to });

    // A form that logs a dose for an earlier time needs to know how the slot
    // stood then; `state` is the one of now.
    const [withTakes] = await withRollingTakes(prisma, user.id, [medication]);
    const slotDoses = slotDosesOf(withTakes ?? medication, userTz, {
      from,
      to: horizon,
    });
    const { start: todayStart } = getUserTodayBounds(now, userTz);
    const serialized: SerializedDoseHistoryRow[] = rows.map((row) => {
      const resolved = resolveLedgerSlot(stillOpenRow(row, ledger), now);
      const wire = resolved
        ? wireDoseState(resolved.state)
        : { state: null, takenLate: false };
      return serializeRow(
        row,
        wire,
        row.kind === "slot"
          ? slotDoseOf(
              slotDoses,
              { state: resolved?.state, at: row.at },
              todayStart,
              row.band?.scheduleId,
            )
          : null,
        withEarlier ? resolved?.missedAfter : undefined,
      );
    });

    // The rows leave out a slot from before the medication was added that no
    // dose answers, so it never reads as missed. A dose can still be logged
    // for it, and a form that offers a day's slots has to know them, or it
    // files a dose taken exactly on time as an extra one (#2279).
    const slotRows = new Set(
      rows.filter((r) => r.kind === "slot").map((r) => r.at.getTime()),
    );
    const earlierSlots = withEarlier
      ? bands
          .filter(
            (b) => b.at >= from && b.at <= to && !slotRows.has(b.at.getTime()),
          )
          .map((b) => ({ b, missedAfter: doseInstantsOfBand(b).missedAfter }))
          .map(({ b, missedAfter }) => ({
            at: b.at.toISOString(),
            timeOfDay: b.timeOfDay,
            missedAfter: missedAfter.toISOString(),
            slotDose: slotDoseOf(
              slotDoses,
              { state: missedAfter > now ? "due" : "missed", at: b.at },
              todayStart,
              b.scheduleId,
            ),
          }))
      : undefined;

    // Doses of another day that are still open, and the one of a plan counted
    // from the last dose, which stands on no row while it is alone.
    const open = wider && openDosesFor(wider, medication, { from, to }, now);
    const openSlotDoses =
      open &&
      slotDosesAt(
        withTakes ?? medication,
        userTz,
        open.map((b) => b.at),
      );
    const openDoses = open?.map((band) => ({
      at: band.at.toISOString(),
      timeOfDay: band.timeOfDay,
      missedAfter: doseInstantsOfBand(band).missedAfter.toISOString(),
      slotDose: slotDoseOf(
        openSlotDoses ?? undefined,
        { state: resolveDoseState(band, null, now).state, at: band.at },
        todayStart,
        band.scheduleId,
      ),
    }));

    annotate({
      action: {
        name: "medication.dose_history",
        entity_type: "medication",
        entity_id: id,
      },
      meta: { row_count: serialized.length, family },
    });

    // The window the recorded doses were read over (#1028): from the
    // requested start to the read horizon, which reaches past `to` only for
    // a dose recorded ahead of its slot.
    return apiSuccess({
      from: from.toISOString(),
      to: horizon.toISOString(),
      family,
      hasExpectedSlots: bands.length > 0,
      rows: serialized,
      ...(earlierSlots && {
        earlierSlots,
        addedAt: medication.createdAt.toISOString(),
        openDoses,
      }),
    });
  },
);
