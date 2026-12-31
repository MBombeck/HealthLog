/**
 * What a reading the person reported starts once it is stored, wherever they
 * reported it: the form, an assistant over MCP, a Telegram reply. The write
 * paths differ in how they validate and dedupe; what follows a stored reading
 * is the same, and it lived in the form's path only, so two readings in the
 * crisis range logged through an assistant raised no urgent notice.
 */
import { emitInsertedMeasurementArrivals } from "@/lib/arrivals/measurement-emit";
import { earliestMeasuredAt } from "@/lib/cache/closed-block";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { maybeEnqueueMorningRefresh } from "@/lib/daily/morning-refresh-trigger";
import type { Measurement } from "@/generated/prisma/client";
import { runSafetyFloorCheck } from "@/lib/illness/safety-floor-check";
import { fireAndForget } from "@/lib/logging/fire-and-forget";
import { satisfyAfterEntry } from "@/lib/measurement-reminders/satisfy-due";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";

/** The columns the follow-up work reads. */
export const REPORTED_READING_SELECT = {
  id: true,
  type: true,
  value: true,
  measuredAt: true,
  glucoseContext: true,
} as const;

/** How the shared tail names each path in the log; the form has no name. */
const TAIL_LABEL = {
  manual: undefined,
  mcp: "mcp",
  telegram: "telegram-measurement",
} as const;

type ReportedReading = Pick<Measurement, keyof typeof REPORTED_READING_SELECT>;

/**
 * In order: the cache, the reminder satisfaction, the arrival and
 * morning-refresh seams, the safety-floor check, and the shared rollup and
 * status tail.
 */
export async function afterReadingsCreated(
  user: { id: string; timezone: string | null },
  rows: readonly ReportedReading[],
  options: {
    symptomsPresent?: boolean;
    /** How the reading was reported. */
    via: "manual" | "mcp" | "telegram";
    /**
     * Rows that were stored already and now hold what was sent again, with
     * the instant they stood at. They are no arrival, and the day they left
     * folds anew too.
     */
    replacedAt?: ReadonlyMap<string, Date>;
  },
): Promise<void> {
  // Every day the write touched: a replaced row names the one it left too.
  const touched = rows.flatMap(({ id, type, measuredAt }) => {
    const before = options.replacedAt?.get(id);
    return [
      { type, measuredAt },
      ...(before ? [{ type, measuredAt: before }] : []),
    ];
  });

  // Flush the caches the write can have changed so the next read paints the
  // new rows. Closed blocks of older readings and cells of other types stay,
  // as after a device sync.
  invalidateUserMeasurements(
    user.id,
    touched.length > 0
      ? {
          touchedFrom: earliestMeasuredAt(touched),
          types: touched.map((row) => row.type),
        }
      : undefined,
  );

  // The reading may answer a check-up: resolved before the answer goes out,
  // so the due counts the page refetches are already right.
  await satisfyAfterEntry(user.id);

  // Feed the shared arrival seams only the rows the create returned. Both
  // callbacks are best-effort: arrival or morning-refresh infrastructure can
  // never turn a committed write into an error response.
  fireAndForget(
    () =>
      emitInsertedMeasurementArrivals(
        user.id,
        rows.filter((row) => !options.replacedAt?.has(row.id)),
        options.via,
      ),
    { action: "arrival.emit" },
  );
  const sleepMeasuredAts = rows
    .filter((row) => row.type === "SLEEP_DURATION")
    .map((row) => row.measuredAt);
  if (sleepMeasuredAts.length > 0) {
    fireAndForget(() => maybeEnqueueMorningRefresh(user.id, sleepMeasuredAts), {
      action: "daily.morning_refresh.enqueue",
    });
  }

  // The absolute clinical safety-floor check on the just-written readings
  // (confirm-gated, module-gated, never diagnoses). The combined BP form
  // lands both arms in one request, so the BP floor sees a whole reading; a
  // single-entry POST carries one arm, so the BP floor only fires through the
  // combined form, while a lone glucose reading is evaluated here. The
  // transient `symptomsPresent` flag lifts a confirmed breach to the
  // symptom-coupled emergency copy. Fire-and-forget — a notification failure
  // never fails the write.
  fireAndForget(
    () =>
      runSafetyFloorCheck({
        userId: user.id,
        written: rows.map((r) => ({
          type: r.type,
          value: r.value,
          measuredAt: r.measuredAt,
          glucoseContext: r.glucoseContext,
        })),
        symptomsPresent: options.symptomsPresent,
        timezone: user.timezone ?? undefined,
      }),
    { action: "measurement.safety_floor.check" },
  );

  // The shared post-mutation tail: rollup recompute (collapsed per (type,
  // day)) + status-insight re-warm, both best-effort. One helper so a future
  // write surface cannot remember one leg and forget the other. Runs inline
  // so the next read of the comprehensive / analytics surface is correct
  // without waiting on pg-boss.
  await afterMeasurementMutation(user.id, touched, {
    source: "manual",
    label: TAIL_LABEL[options.via],
  });
}
