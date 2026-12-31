/**
 * The expected-against-actual dose timeline of one medication.
 *
 *   GET /api/medications/[id]/cadence?days=30
 *
 * The timeline, the four chips and the next dose are read from the dose
 * ledger the card, the history and the reminder worker read. No released
 * client calls the route any more; it is announced as deprecated and goes
 * with the next minor.
 */

import { NextRequest } from "next/server";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { apiError, apiSuccess, returnAllZodIssues } from "@/lib/api-response";
import {
  COMPLIANCE_LEDGER_WINDOW_DAYS,
  tallyLedgerRows,
} from "@/lib/analytics/compliance/ledger";
import { shownRate } from "@/lib/medications/shown-adherence";
import { streaksFromLedger } from "@/lib/analytics/compliance/streaks";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedger,
} from "@/lib/medications/dose-state/ledger";
import type { DoseHistoryRow } from "@/lib/medications/scheduling/dose-history";
import { computeNextDueAt } from "@/lib/medications/scheduling/next-due";
import { assertMedicationOwnership } from "@/lib/medications/route-guards";
import { startOfLocalDayInTz } from "@/lib/tz/local-day";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { NOT_MERGED_AWAY } from "@/lib/medications/merge/not-merged";

const DAY_MS = 24 * 60 * 60 * 1000;
/** How far ahead the next dose is looked for. */
const NEXT_DOSE_HORIZON_DAYS = 14;

type RouteParams = { params: Promise<{ id: string }> };

const querySchema = z.object({
  days: z.coerce.number().int().min(1).max(180).optional(),
});

export const GET = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireRecordAuth("read", "medications");
    const { id } = await params;

    // v1.4.25 — privacy gate hoisted to the shared helper.
    const guard = await assertMedicationOwnership(id, user.id);
    if (guard) return guard;

    const med = await prisma.medication.findUnique({
      where: { id, ...NOT_MERGED_AWAY },
      include: DOSE_LEDGER_MEDICATION_INCLUDE,
    });
    if (!med) {
      return apiError("Medication not found", 404);
    }

    const url = new URL(request.url);
    const parsed = querySchema.safeParse({
      days: url.searchParams.get("days") ?? undefined,
    });
    if (!parsed.success) {
      // v1.4.43 — multi-issue 422.
      return returnAllZodIssues(parsed.error, 422);
    }
    const windowDays = parsed.data.days ?? 30;
    const asOf = new Date();

    const from = new Date(asOf.getTime() - windowDays * DAY_MS);
    const userTz = await resolveUserTimezone(user.id);

    const ledger = await loadDoseLedger({
      medication: med,
      userId: user.id,
      userTz,
      // The whole ledger year, so the streak is the card's.
      from: new Date(asOf.getTime() - COMPLIANCE_LEDGER_WINDOW_DAYS * DAY_MS),
      to: new Date(asOf.getTime() + NEXT_DOSE_HORIZON_DAYS * DAY_MS),
      now: asOf,
    });
    const slots = ledger.rows.filter((row) => row.kind === "slot");
    const past = slots.filter((row) => row.at <= asOf);
    const timeline = past.filter((row) => row.at >= from);
    const tally = tallyLedgerRows(timeline);
    const adherenceRate = shownRate(tally);
    const scheduleIndex = (row: Pick<DoseHistoryRow, "timeOfDay">) =>
      Math.max(
        0,
        med.schedules.findIndex(
          (s) => row.timeOfDay !== null && s.timesOfDay.includes(row.timeOfDay),
        ),
      );
    // Whether the plan holds another dose at all, however far ahead: with
    // none left the streak ends with its last one.
    const nextDueAt = computeNextDueAt({
      medication: med,
      schedules: med.schedules,
      now: asOf,
      userTz,
      lastIntakeAt: ledger.rollingAnchor,
    });
    const streaks = (rows: DoseHistoryRow[]) =>
      streaksFromLedger(rows, asOf, userTz, nextDueAt);
    const next = [
      ...slots.flatMap((row) =>
        row.at > asOf && row.status === "upcoming" && row.band
          ? [row.band]
          : [],
      ),
      ...ledger.openRollingBands.filter((band) => band.at > asOf),
    ].sort((a, b) => a.at.getTime() - b.at.getTime())[0];

    annotate({
      action: {
        name: "medication.cadence",
        entity_type: "medication",
        entity_id: id,
      },
      meta: {
        window_days: windowDays,
        slots: timeline.length,
      },
    });

    return apiSuccess({
      windowDays,
      anchorIso: med.createdAt.toISOString(),
      next: next
        ? {
            windowStart: next.at.toISOString(),
            windowEnd: next.onTimeEnd.toISOString(),
            scheduleIndex: scheduleIndex(next),
          }
        : null,
      chips: {
        adherenceRate,
        currentStreak: streaks(past).current,
        longestStreak: streaks(timeline).longest,
        missedLast30: tally.missed,
        windowDays,
      },
      timeline: timeline.map((row) => ({
        day: startOfLocalDayInTz(row.at, userTz).toISOString(),
        windowStart: row.at.toISOString(),
        windowEnd: (row.band?.onTimeEnd ?? row.at).toISOString(),
        scheduleIndex: scheduleIndex(row),
        status:
          row.status === "taken_on_time" || row.status === "taken_late"
            ? "taken"
            : row.status,
      })),
    });
  },
);
