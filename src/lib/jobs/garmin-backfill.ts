/**
 * The Garmin history backfill: every resource's history, read once,
 * in resumable slices through the shared integration backfill lane.
 *
 * The hourly sync reads a window of recent days; everything older is this
 * job's. A connect clears `garminBackfillCompletedAt` and sends the first
 * slice; boot discovery re-offers every connection whose stamp is unset. A
 * slice walks the resources in `GARMIN_BACKFILL_STEPS` order, window by
 * window, noting after every window where it got to
 * (`../garmin/backfill-progress.ts`). It ends on its own budget, on the
 * job's, when another heavy job wants the lane, or on Garmin's rate limit
 * (waiting at least as long as `Retry-After` asks), and the next slice picks
 * up at the window it stopped before. A window Garmin answers with a server
 * error is halved and read again at once, down to a month
 * (`narrowedBackfillWindowDays`), and the narrower width is kept in the note.
 * A slice that made no progress because Garmin answered even that with a
 * server error is sent again by the drain after a growing wait
 * (`integration-backfill-retry.ts`), from the same window.
 *
 * Each resource walks on its own: one that keeps failing holds back none of
 * the others, the history probes included (`learnedHistoryFloor`).
 *
 * A refused key ends the chain: the connection is parked at
 * `reauth_required` and a reconnect starts a new chain where this one
 * stopped.
 *
 * The readings through the day (heart rate, SpO2, the overnight HRV) are
 * read one day per request, newest first, from the day the step first ran,
 * so an account whose history was imported before these steps existed reads
 * them back from today. Their requests are spaced
 * (`GARMIN_INTRADAY_PACE_MS`): Garmin publishes no allowance, and a history
 * of years is thousands of them. A rate limit stops the slice like any other.
 */
import { ACTIVE_ACCOUNT } from "@/lib/account-deletion/active-account";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { prisma } from "@/lib/db";
import { annotate, getEvent } from "@/lib/logging/context";
import { getGlobalBoss } from "@/lib/jobs/boss-instance";
import {
  enqueueIntegrationBackfillAdmission,
  INTEGRATION_BACKFILL_CONTINUATION_DELAY_SECONDS,
  integrationBackfillSourceOptions,
} from "@/lib/jobs/integration-backfill-admission";
import { LANE_YIELD_DELAY_SECONDS, laneWanted } from "@/lib/jobs/heavy-lane";
import { narrowedBackfillWindowDays } from "@/lib/jobs/integration-backfill-retry";
import { reportJobProgress } from "@/lib/jobs/job-observer";
import {
  learnedHistoryFloor,
  type BackfillFloor,
} from "@/lib/integrations/backfill-history-floor";
import { isReauthRequired } from "@/lib/integrations/status";
import { backfillIncomplete } from "@/lib/integrations/page-walk";
import { isCycleAvailableForUser } from "@/lib/cycle/gate";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import {
  GarminSession,
  isGarminKeyRefusal,
  isGarminRateLimit,
  type GarminTransport,
} from "@/lib/garmin/client";
import {
  getGarminCredentials,
  rememberGarminKeyExpiry,
} from "@/lib/garmin/credentials";
import {
  periodFromGarminCycleSummary,
  readGarminCycleSummary,
  writeGarminPeriod,
} from "@/lib/garmin/cycle-sync";
import { garminUnavailableCode } from "@/lib/garmin/unavailable";
import {
  GARMIN_RESOURCE_WINDOW_DAYS,
  readGarminWindow,
  retireGarminSleepDays,
  recordGarminSyncFailure,
  upsertGarminMeasurements,
} from "@/lib/garmin/sync";
import { upsertGarminWorkouts } from "@/lib/garmin/sync-workouts";
import {
  GARMIN_INTRADAY_RESOURCES,
  readGarminIntradayDay,
  writeGarminIntraday,
  type GarminIntradayResource,
} from "@/lib/garmin/intraday";
import {
  GARMIN_BACKFILL_STEPS,
  GARMIN_HISTORY_FLOOR,
  garminBackfillProgressJson,
  readGarminBackfillProgress,
  type GarminBackfillProgress,
  type GarminBackfillStep,
  type GarminBackfillStepState,
} from "@/lib/garmin/backfill-progress";
import { GARMIN_BACKFILL_QUEUE } from "./garmin-backfill-queue";

/** One slice: five minutes of walking, then the rest is the next slice's. */
export const GARMIN_BACKFILL_SLICE_MS = 5 * 60 * 1000;

/** The pause after a rate limit that named no wait. */
export const GARMIN_BACKFILL_THROTTLED_DELAY_SECONDS = 15 * 60;

/**
 * The highest slice a chain may reach. Eighteen years of history is a few
 * hundred windows in all; a slice writes dozens. A chain past this count
 * counts progress it does not make.
 */
export const GARMIN_BACKFILL_MAX_SLICE = 500;

/** The resources that find where history starts; walked first. */
const HISTORY_PROBES: readonly GarminBackfillStep[] = ["daily", "activities"];

/** How far before the learned history start the other resources reach. */
const HISTORY_MARGIN_DAYS = 7;

/** The steps read in day-sized requests. */
function isIntradayStep(
  step: GarminBackfillStep,
): step is GarminIntradayResource {
  return (GARMIN_INTRADAY_RESOURCES as readonly string[]).includes(step);
}

/** Days per window of an intraday step: one request each. */
const INTRADAY_WINDOW_DAYS = 7;

/** The least time between two intraday requests of the backfill. */
const GARMIN_INTRADAY_PACE_MS = 2000;

/**
 * Days in a row without a reading after which an intraday step ends: the
 * watch of that time did not record the kind (an older model without SpO2
 * or overnight HRV), and walking on would only spend requests. Sixty days
 * covers a watch left in a drawer for weeks; a year cost up to 366 requests
 * per kind and account against an allowance Garmin does not publish.
 */
export const GARMIN_INTRADAY_EMPTY_STOP_DAYS = 60;

/**
 * Seconds between the boot discovery's start of one account's import and
 * the next, so the accounts do not all ask Garmin in the same minutes.
 */
export const GARMIN_BACKFILL_ACCOUNT_SPREAD_SECONDS = 300;

/** Window size of the history walk per resource (the probes read wide). */
const BACKFILL_WINDOW_DAYS: Record<
  Exclude<GarminBackfillStep, "cycle" | GarminIntradayResource>,
  number
> = {
  daily: GARMIN_RESOURCE_WINDOW_DAYS.daily,
  activities: 365,
  sleep: 93,
  hrv: 93,
  weight: 186,
};

/** Cycles read per slice at most (one request each). */
const MAX_CYCLES_PER_SLICE = 60;

export interface GarminBackfillPayload {
  userId: string;
  enqueuedAt: string;
}

export interface GarminBackfillSliceOptions {
  sliceMs?: number;
  now?: () => number;
  transport?: GarminTransport;
  /** The pause between intraday requests; tests pass 0. */
  intradayPaceMs?: number;
}

type StopReason = "budget" | "lane_wanted" | "rate_limited";

function minDay(
  a: string | undefined,
  b: string | undefined,
): string | undefined {
  if (b === undefined) return a;
  return a === undefined || b < a ? b : a;
}

function floorFor(
  step: GarminBackfillStep,
  progress: GarminBackfillProgress,
): BackfillFloor | undefined {
  // Weigh-ins can predate the first watch (a scale-only account has no watch
  // at all), so the weight walk goes to the floor on its own and does not
  // wait for, or move, the learned history start.
  if (HISTORY_PROBES.includes(step) || step === "weight") {
    return { day: GARMIN_HISTORY_FLOOR, final: true };
  }
  return learnedHistoryFloor(
    progress,
    GARMIN_HISTORY_FLOOR,
    HISTORY_MARGIN_DAYS,
  );
}

/** The window width a step is read at: the narrowed one, else the default. */
function windowDaysFor(
  step: Exclude<GarminBackfillStep, "cycle">,
  state: GarminBackfillStepState,
): number {
  if (isIntradayStep(step)) return INTRADAY_WINDOW_DAYS;
  return state.windowDays ?? BACKFILL_WINDOW_DAYS[step];
}

function settleHistoryStart(progress: GarminBackfillProgress): void {
  if (progress.historyStart !== undefined) return;
  if (HISTORY_PROBES.every((s) => progress.steps[s]?.done)) {
    progress.historyStart = progress.oldestSeen ?? null;
  }
}

/**
 * Write the progress note, only while the connection the slice started on is
 * still the stored one. A disconnect, or a new key, changes
 * `garminConnectedAt`; a slice still in flight then writes nothing, so it can
 * neither restore a cleared note nor stamp a new key's history as done.
 * Returns whether the write landed.
 */
async function saveProgress(
  userId: string,
  connectedAt: Date | null,
  progress: GarminBackfillProgress,
  completedAt?: Date,
): Promise<boolean> {
  const res = await prisma.user.updateMany({
    where: {
      id: userId,
      garminApiKeyEncrypted: { not: null },
      garminConnectedAt: connectedAt,
    },
    data: {
      garminBackfillProgress: garminBackfillProgressJson(progress),
      ...(completedAt ? { garminBackfillCompletedAt: completedAt } : {}),
    },
  });
  return res.count > 0;
}

interface SliceContext {
  userId: string;
  /** The connection the slice started on (see `saveProgress`). */
  connectedAt: Date | null;
  tz: string;
  progress: GarminBackfillProgress;
  session: GarminSession;
  cycleAvailable: boolean;
  shouldStop: () => boolean;
  now: () => number;
  deadline: number;
  /** The account's today, where an intraday step starts. */
  today: string;
  intradayPaceMs: number;
  /** When the slice last asked Garmin for a day of readings. */
  lastIntradayAt?: number;
}

interface SliceWalk {
  imported: number;
  windowsWritten: number;
  newlySettled: number;
  /** Windows narrowed after a server error (each is read again at once). */
  narrowed: number;
  stopReason: StopReason | null;
  retryAfterMs: number | undefined;
  failure: unknown;
  failures: GarminBackfillStep[];
  /** The connection changed under the slice; nothing more was written. */
  replaced: boolean;
}

/**
 * Read one window of a step and write it. Returns rows written, or null when
 * the step reached its end (the cycle walk found no older cycle).
 */
async function readStepWindow(
  ctx: SliceContext,
  step: GarminBackfillStep,
  state: GarminBackfillStepState,
  floor: string,
): Promise<number | null> {
  const { userId, progress, session } = ctx;
  if (isIntradayStep(step)) {
    return readIntradayWindow(ctx, step, state, floor);
  }
  if (step === "cycle") {
    const summary = await readGarminCycleSummary(session, state.before);
    const period = periodFromGarminCycleSummary(summary, progress.anchor);
    // No logged cycle at or before this day: the walk is over.
    if (!period || period.start > state.before) return null;
    await writeGarminPeriod(userId, period);
    state.before = shiftDateKey(period.start, -1);
    return 0;
  }
  const shifted = shiftDateKey(state.before, -(windowDaysFor(step, state) - 1));
  const startDate = shifted < floor ? floor : shifted;
  const read = await readGarminWindow(
    session,
    step,
    { startDate, endDate: state.before },
    ctx.tz,
  );
  if (step === "sleep")
    await retireGarminSleepDays(userId, read.sleepEmptyDays);
  let written = await upsertGarminMeasurements(userId, read.measurements, {
    emitArrivals: false,
  });
  written += await upsertGarminWorkouts(userId, read.workouts, {
    emitArrivals: false,
  });
  // The measurement tail clears its own cells; a workout has no tail here.
  if (read.workouts.length > 0) invalidateUserMeasurements(userId);
  if (HISTORY_PROBES.includes(step)) {
    progress.oldestSeen = minDay(progress.oldestSeen, read.oldestDay);
  }
  state.before = shiftDateKey(startDate, -1);
  return written;
}

/**
 * Read up to a window of days of an intraday step, newest first, writing each
 * day as it comes, so a limit mid-window loses no written day. Returns rows
 * written, or null when the step ended on a long run of empty days.
 */
async function readIntradayWindow(
  ctx: SliceContext,
  step: GarminIntradayResource,
  state: GarminBackfillStepState,
  floor: string,
): Promise<number | null> {
  let written = 0;
  for (let i = 0; i < INTRADAY_WINDOW_DAYS && state.before >= floor; i++) {
    const wait =
      ctx.lastIntradayAt === undefined
        ? 0
        : ctx.lastIntradayAt + ctx.intradayPaceMs - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    ctx.lastIntradayAt = Date.now();
    const day = state.before;
    const rows = await readGarminIntradayDay(ctx.session, step, day);
    written += await writeGarminIntraday(ctx.userId, rows, {
      emitArrivals: false,
    });
    state.emptyDays = rows.length > 0 ? 0 : (state.emptyDays ?? 0) + 1;
    state.before = shiftDateKey(day, -1);
    if (state.emptyDays >= GARMIN_INTRADAY_EMPTY_STOP_DAYS) return null;
  }
  return written;
}

/** Walk the steps until the slice's budget, the lane, a limit or the end. */
async function walkSlice(ctx: SliceContext): Promise<SliceWalk> {
  const { userId, progress } = ctx;
  const out: SliceWalk = {
    imported: 0,
    windowsWritten: 0,
    newlySettled: 0,
    narrowed: 0,
    stopReason: null,
    retryAfterMs: undefined,
    failure: undefined,
    failures: [],
    replaced: false,
  };
  const save = async (): Promise<boolean> => {
    if (await saveProgress(userId, ctx.connectedAt, progress)) return true;
    out.replaced = true;
    return false;
  };
  const settle = async (state: { done?: boolean }): Promise<boolean> => {
    state.done = true;
    out.newlySettled += 1;
    settleHistoryStart(progress);
    return save();
  };

  walk: for (const step of GARMIN_BACKFILL_STEPS) {
    // An intraday step starts at today, not at the anchor: on an account
    // whose history was imported before the step existed, the days since
    // the anchor are history too.
    const state = progress.steps[step] ?? {
      before: isIntradayStep(step) ? ctx.today : progress.anchor,
    };
    progress.steps[step] = state;
    if (state.done) continue;
    const edge = floorFor(step, progress);
    // Nothing seen yet that says where history starts: this resource waits,
    // the ones after it do not.
    if (edge === undefined) continue;
    const floor = edge.day;
    if (
      (step === "cycle" && !ctx.cycleAvailable) ||
      progress.unavailable?.[step]
    ) {
      if (!(await settle(state))) break walk;
      continue;
    }
    let windows = 0;
    while (!state.done) {
      if (state.before <= floor) {
        // As far as the probes have seen so far: wait there until they reach
        // further or settle where history starts.
        if (!edge.final) break;
        if (!(await settle(state))) break walk;
        break;
      }
      if (
        ctx.shouldStop() ||
        ctx.now() >= ctx.deadline ||
        (step === "cycle" && windows >= MAX_CYCLES_PER_SLICE)
      ) {
        out.stopReason = "budget";
        break walk;
      }
      if (laneWanted()) {
        out.stopReason = "lane_wanted";
        break walk;
      }
      try {
        windows += 1;
        const written = await readStepWindow(ctx, step, state, floor);
        if (written === null) {
          if (!(await settle(state))) break walk;
          break;
        }
        out.imported += written;
        state.windows = (state.windows ?? 0) + 1;
        out.windowsWritten += 1;
        if (!(await save())) break walk;
      } catch (err) {
        const code = garminUnavailableCode(step, err);
        if (code) {
          // Garmin will not serve this resource to this account: the step
          // is done, noted once, and does not hold the backfill open.
          progress.unavailable = { ...progress.unavailable, [step]: code };
          annotate({
            meta: { "garmin.resource.unavailable": { resource: step, code } },
          });
          if (!(await settle(state))) break walk;
          break;
        }
        if (isGarminKeyRefusal(err)) {
          await recordGarminSyncFailure(userId, err);
          out.failure = err;
          out.failures.push(step);
          break walk;
        }
        if (isGarminRateLimit(err)) {
          out.stopReason = "rate_limited";
          out.retryAfterMs = err.retryAfterMs;
          // An intraday step wrote the days before the refused one.
          if (isIntradayStep(step)) await save();
          break walk;
        }
        const narrower =
          step === "cycle"
            ? null
            : narrowedBackfillWindowDays(err, windowDaysFor(step, state));
        if (narrower !== null) {
          // Too wide for Garmin today: read the same days in smaller pieces,
          // and keep the width so the next slice starts there.
          annotate({
            meta: {
              "garmin.backfill.narrowed": {
                resource: step,
                before: state.before,
                windowDays: narrower,
              },
            },
          });
          state.windowDays = narrower;
          out.narrowed += 1;
          if (!(await save())) break walk;
          continue;
        }
        // One resource's failure stays with it; the window is read again
        // next slice.
        out.failures.push(step);
        out.failure ??= err;
        getEvent()?.addWarning(
          `garmin backfill: ${step} before ${state.before} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        continue walk;
      }
    }
  }
  return out;
}

/**
 * Run one slice of the backfill for one account. Returns how many rows it
 * wrote and whether it sent the next slice.
 */
export async function runGarminBackfillForUser(
  userId: string,
  shouldStop: () => boolean = () => false,
  slice: number = 0,
  options: GarminBackfillSliceOptions = {},
): Promise<{ imported: number; continued: boolean }> {
  if (slice > GARMIN_BACKFILL_MAX_SLICE) {
    throw new Error(
      `garmin backfill for user ${userId} reached slice ${slice}, past the ceiling of ${GARMIN_BACKFILL_MAX_SLICE}`,
    );
  }
  const now = options.now ?? Date.now;
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { garminBackfillProgress: true, garminBackfillCompletedAt: true },
  });
  if (!user || user.garminBackfillCompletedAt) {
    return { imported: 0, continued: false };
  }
  const creds = await getGarminCredentials(userId);
  if (!creds) {
    // Disconnected since the job was sent: nothing to read, and a reconnect
    // reopens the backfill.
    return { imported: 0, continued: false };
  }
  if (await isReauthRequired(userId, "garmin")) {
    annotate({
      action: { name: "garmin.backfill.skipped_reauth", details: { slice } },
    });
    return { imported: 0, continued: false };
  }

  const tz = await resolveUserTimezone(userId);
  const progress: GarminBackfillProgress = readGarminBackfillProgress(
    user.garminBackfillProgress,
  ) ?? { anchor: userDayKey(new Date(now()), tz), steps: {} };
  const session = new GarminSession({
    userId,
    apiKey: creds.apiKey,
    region: creds.region,
    transport: options.transport,
  });
  const walked = await walkSlice({
    userId,
    connectedAt: creds.connectedAt,
    tz,
    progress,
    session,
    cycleAvailable: await isCycleAvailableForUser(userId),
    shouldStop,
    now,
    deadline: now() + (options.sliceMs ?? GARMIN_BACKFILL_SLICE_MS),
    today: userDayKey(new Date(now()), tz),
    intradayPaceMs: options.intradayPaceMs ?? GARMIN_INTRADAY_PACE_MS,
  });
  const { imported, windowsWritten, newlySettled, narrowed } = walked;
  const { stopReason, failures } = walked;
  const { retryAfterMs, failure } = walked;
  if (walked.replaced) {
    // Disconnected or given a new key mid-slice: the new connection's own
    // chain (sent by its connect) takes it from here.
    annotate({
      action: { name: "garmin.backfill.replaced", details: { slice } },
    });
    return { imported, continued: false };
  }

  try {
    await rememberGarminKeyExpiry(
      userId,
      session.learnedKeyExpiresAt,
      creds.keyExpiresAt,
      { exchanged: session.proven },
    );
  } catch (err) {
    // A convenience; the backfill does not depend on it.
    getEvent()?.addWarning(`garmin backfill: key expiry note failed: ${err}`);
  }

  const settled = GARMIN_BACKFILL_STEPS.every((s) => progress.steps[s]?.done);
  annotate({
    meta: {
      "garmin.backfill.slice": {
        slice,
        stopReason,
        failures,
        windowsWritten,
        imported,
        historyStart: progress.historyStart ?? null,
        edges: Object.fromEntries(
          Object.entries(progress.steps).map(([n, s]) => [
            n,
            s!.done ? "done" : s!.before,
          ]),
        ),
      },
    },
  });
  reportJobProgress({
    garmin_backfill_slice: slice,
    garmin_backfill_windows: windowsWritten,
  });

  if (settled && stopReason === null && failures.length === 0) {
    if (
      !(await saveProgress(
        userId,
        creds.connectedAt,
        progress,
        new Date(now()),
      ))
    ) {
      return { imported, continued: false };
    }
    annotate({
      action: {
        name: "garmin.backfill.complete",
        details: { imported, slice },
      },
    });
    return { imported, continued: false };
  }

  if (isGarminKeyRefusal(failure)) {
    // Parked; a reconnect sends the next chain.
    return { imported, continued: false };
  }

  const progressed = windowsWritten > 0 || newlySettled > 0 || narrowed > 0;
  if (progressed || stopReason === "rate_limited") {
    const delaySeconds =
      stopReason === "rate_limited"
        ? Math.max(
            INTEGRATION_BACKFILL_CONTINUATION_DELAY_SECONDS,
            retryAfterMs !== undefined
              ? Math.ceil(retryAfterMs / 1000)
              : GARMIN_BACKFILL_THROTTLED_DELAY_SECONDS,
          )
        : stopReason === "lane_wanted"
          ? LANE_YIELD_DELAY_SECONDS
          : INTEGRATION_BACKFILL_CONTINUATION_DELAY_SECONDS;
    if (await sendNextSlice(userId, slice, delaySeconds)) {
      annotate({
        action: {
          name: "garmin.backfill.continued",
          details: { slice, stopReason, windowsWritten, delaySeconds },
        },
      });
      return { imported, continued: true };
    }
  }

  // The provider's error rides as the cause: the drain reads it to send a
  // slice that met an outage again later (`integration-backfill-retry.ts`).
  throw backfillIncomplete(
    `garmin backfill incomplete for user ${userId} (slice ${slice}${stopReason ? `, stopped on ${stopReason}` : ""}${failure instanceof Error ? `: ${failure.message}` : ""})`,
    failure,
  );
}

async function sendNextSlice(
  userId: string,
  slice: number,
  delaySeconds: number,
): Promise<boolean> {
  if (slice + 1 > GARMIN_BACKFILL_MAX_SLICE) return false;
  const boss = getGlobalBoss();
  if (!boss) return false;
  const sent = await enqueueIntegrationBackfillAdmission(
    boss,
    {
      kind: "garmin-backfill",
      data: { userId, enqueuedAt: new Date().toISOString(), slice: slice + 1 },
    },
    delaySeconds,
  );
  return Boolean(sent);
}

/**
 * Boot-time discovery: every live account with a Garmin key whose backfill is
 * not stamped. Idempotent across reboots; errors come back in the result so
 * the worker boot never fails on a miss.
 */
export async function enqueueBootTimeGarminBackfill(
  startAfterSeconds: number = 0,
): Promise<{ enqueued: number; skipped: number; error: string | null }> {
  const boss = getGlobalBoss();
  if (!boss) return { enqueued: 0, skipped: 0, error: null };
  try {
    const users = await prisma.user.findMany({
      where: {
        garminBackfillCompletedAt: null,
        garminApiKeyEncrypted: { not: null },
        ...ACTIVE_ACCOUNT,
      },
      select: { id: true },
    });
    let enqueued = 0;
    let skipped = 0;
    for (const [index, { id: userId }] of users.entries()) {
      const payload: GarminBackfillPayload = {
        userId,
        enqueuedAt: new Date().toISOString(),
      };
      const jobId = await boss.send(
        GARMIN_BACKFILL_QUEUE,
        payload,
        integrationBackfillSourceOptions(
          `garmin-backfill|${userId}`,
          startAfterSeconds + index * GARMIN_BACKFILL_ACCOUNT_SPREAD_SECONDS,
        ),
      );
      if (jobId) enqueued += 1;
      else skipped += 1;
    }
    return { enqueued, skipped, error: null };
  } catch (err) {
    return {
      enqueued: 0,
      skipped: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
