/**
 * v1.18.11 — Withings ECG / AFib capture.
 * v1.19.0  — full ECG waveform capture (the raw signal samples).
 *
 * The Withings Heart List endpoint (`POST /v2/heart?action=list`) returns one
 * entry per on-device ECG recording made by the ScanWatch family. Each entry
 * carries the device's OWN AFib screening verdict under `ecg.afib`. HealthLog
 * captured none of this before — the signal was fetched by no path and dropped.
 *
 * v1.19.0 additionally fetches each recording's full waveform via the Heart
 * `get` endpoint (`POST /v2/heart?action=get&signalid=<id>`), which returns the
 * micro-volt sample array (`body.signal`) plus `body.sampling_frequency`
 * (Hz) and an optional average `body.heart_rate`. The sample array is raw
 * health data, so it is stored AES-256-GCM ENCRYPTED at rest in the new
 * `EcgRecording.waveformEncrypted` Bytes column (fail-closed crypto, the
 * `CoachMessage.encryptedContent` precedent). The descriptors (frequency,
 * sample count, duration, lead, average HR, AFib verdict) stay plaintext so a
 * future trace renderer reads them without a per-row decrypt. RENDERING UI IS
 * OUT OF SCOPE for v1.19.0 — this remains ingest-only.
 *
 * This mirrors the v1.10.0 categorical-event treatment the Apple-Health bridge
 * already gives the Watch's irregular-rhythm notification: HealthLog stores
 * ONLY the verdict the device's certified algorithm produced. It never sees a
 * raw ECG waveform, never re-classifies, and never emits a diagnosis. Each
 * recording lands as one `IRREGULAR_RHYTHM_NOTIFICATION` Measurement row with
 * `value = 1` (one fired recording), `unit = "event"`, and the device verdict
 * in the `rhythmClassification` column — the SAME enum + column + CHECK
 * constraint (migration 0105) the Apple path uses, so there is NO migration
 * and no iOS-contract change. The rows flow to `/api/sync/changes` under the
 * `WITHINGS` source like every other server-side fetch.
 *
 * AFib code → verdict (Withings Heart List `ecg.afib`):
 *   - 0 → NOT_DETECTED   (algorithm ran, no AFib flagged)
 *   - 1 → IRREGULAR      (possible AFib flagged — AWARENESS ONLY, never a
 *                         HealthLog diagnosis)
 *   - any other code (inconclusive / poor recording / high-HR) → INCONCLUSIVE
 *
 * The Heart List endpoint is served under the `user.metrics` scope (already
 * requested for every Withings connection since W5d), so — unlike the
 * sleep/activity endpoints — it needs no `user.activity` scope gate.
 *
 * Idempotency: each recording carries a stable `signalid`; the externalId is
 * `withings:ecg:<userId>:<signalid>` (or the timestamp when a recording omits
 * `signalid`). Upsert keys on `(userId, type, source = WITHINGS, externalId)`
 * so a re-sync overwrites the recording's verdict in place rather than
 * inserting a duplicate.
 */
import { withoutExcludedReadings } from "@/lib/sync-exclusions/filter";
import type {
  MeasurementType,
  RhythmClassification,
} from "@/generated/prisma/client";

import { prisma } from "@/lib/db";
import { annotate, getEvent } from "@/lib/logging/context";
import { safeFetch } from "@/lib/safe-fetch";
import { persistEcgRecording } from "@/lib/ecg/persist-recording";
import { afterProviderWrite } from "@/lib/integrations/sync-kit/after-write";

import {
  WithingsApiError,
  classifyWithingsResponse,
} from "./response-classifier";
import {
  WITHINGS_LEG_ECG,
  getValidToken,
  recordWithingsSyncFailure,
} from "./sync";
import {
  isPlanGatedError,
  isPlanReprobeDue,
  parseWithingsApiPlanState,
  persistWithingsPlanLeg,
} from "./api-plan";
import {
  isReauthRequired,
  recordSyncFailure,
  recordSyncSuccess,
} from "@/lib/integrations/status";
import { walkPages } from "@/lib/integrations/page-walk";
import { WITHINGS_MAX_PAGES, withingsNextOffset } from "./client";

const WITHINGS_HEART_URL = "https://wbsapi.withings.net/v2/heart";

/** The categorical EVENT type every ECG recording lands under. */
const ECG_TYPE: MeasurementType = "IRREGULAR_RHYTHM_NOTIFICATION";
/** Canonical unit for an EVENT row (one fired recording). */
const ECG_UNIT = "event";

/**
 * Default backfill window for the first ECG sync of a connection. Matches the
 * sleep/activity ingest windows so a reconnect lights up 30 days of history.
 */
const ECG_BACKFILL_DAYS = 30;

/**
 * One Heart List entry from `POST /v2/heart?action=list`. The AFib verdict
 * lives under `ecg.afib`; `signalid` is the stable per-recording id used for
 * the externalId. `timestamp` is unix seconds.
 */
export interface WithingsHeartEntry {
  timestamp: number;
  ecg?: {
    signalid?: number;
    afib?: number;
  } | null;
}

/**
 * Map a Withings `ecg.afib` code to the HealthLog `RhythmClassification`
 * verdict. Returns `null` when the entry carries no ECG / no afib code so the
 * caller can skip a non-ECG heart entry (e.g. a manual BP measurement) without
 * an error.
 */
export function mapWithingsAfib(
  afib: number | null | undefined,
): RhythmClassification | null {
  if (typeof afib !== "number" || !Number.isFinite(afib)) return null;
  switch (afib) {
    case 0:
      return "NOT_DETECTED";
    case 1:
      return "IRREGULAR";
    default:
      // Inconclusive / poor recording / high-HR — the device could not return
      // a clean positive/negative AFib verdict.
      return "INCONCLUSIVE";
  }
}

/**
 * Fetch the Heart List for the given window. Returns the raw entries (no DB
 * write) so the caller composes the upsert step. Paginates via the response's
 * `more` / `offset` like the Measure endpoint.
 */
export async function fetchWithingsHeartList(
  accessToken: string,
  startdate: number,
  enddate: number,
): Promise<WithingsHeartEntry[]> {
  const walk = await walkPages<number, WithingsHeartEntry>(
    "withings.heart",
    WITHINGS_MAX_PAGES,
    async (cursor, page) => {
      const offset = cursor ?? 0;
      const params = new URLSearchParams({
        action: "list",
        startdate: String(startdate),
        enddate: String(enddate),
        offset: String(offset),
      });

      const pageStart = performance.now();
      const res = await safeFetch(WITHINGS_HEART_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Bearer ${accessToken}`,
        },
        body: params.toString(),
      });
      const json = await res.json();
      const verdict = classifyWithingsResponse(res.status, json);
      getEvent()?.addExternalCall({
        service: "withings",
        method: `fetchWithingsHeartList(page=${page})`,
        duration_ms: Math.round(performance.now() - pageStart),
        status: res.status,
        error:
          verdict.classification === "success" ? undefined : verdict.reason,
      });
      if (verdict.classification !== "success") {
        throw new WithingsApiError({
          verb: "heart",
          classification: verdict.classification,
          withingsStatus: verdict.withingsStatus,
          reason: verdict.reason,
          upstreamError:
            typeof json?.error === "string" ? json.error : undefined,
        });
      }

      const body = json.body ?? {};
      const series: WithingsHeartEntry[] = body.series ?? [];
      return { items: series, next: withingsNextOffset(body, offset) };
    },
    0,
  );
  return walk.items;
}

/**
 * The Heart `get` response body for a single ECG signal. `signal` is the
 * micro-volt sample array; `sampling_frequency` is the rate in Hz used to map
 * a sample index to its time offset. `heart_rate` (average BPM for the strip)
 * and `wavelets` are optional and source-version dependent — we capture the
 * average HR when present and ignore the wavelet transform.
 */
export interface WithingsHeartSignal {
  signal?: number[] | null;
  sampling_frequency?: number | null;
  heart_rate?: number | null;
}

/**
 * Fetch the full waveform for one ECG recording via `action=get`. Returns the
 * raw signal body (no DB write) so the caller composes the encrypt + persist
 * step. Returns `null` when the recording carries no usable signal array so
 * the caller can skip waveform storage without failing the whole sync.
 */
export async function fetchWithingsHeartSignal(
  accessToken: string,
  signalId: number,
): Promise<WithingsHeartSignal | null> {
  const params = new URLSearchParams({
    action: "get",
    signalid: String(signalId),
  });

  const callStart = performance.now();
  const res = await safeFetch(WITHINGS_HEART_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Bearer ${accessToken}`,
    },
    body: params.toString(),
  });
  const json = await res.json();
  const verdict = classifyWithingsResponse(res.status, json);
  getEvent()?.addExternalCall({
    service: "withings",
    method: "fetchWithingsHeartSignal",
    duration_ms: Math.round(performance.now() - callStart),
    status: res.status,
    error: verdict.classification === "success" ? undefined : verdict.reason,
  });
  if (verdict.classification !== "success") {
    throw new WithingsApiError({
      verb: "heart",
      classification: verdict.classification,
      withingsStatus: verdict.withingsStatus,
      reason: verdict.reason,
      upstreamError: typeof json?.error === "string" ? json.error : undefined,
    });
  }

  const body = json.body ?? {};
  const signal = Array.isArray(body.signal)
    ? body.signal.filter((n: unknown): n is number => typeof n === "number")
    : null;
  if (!signal || signal.length === 0) return null;

  return {
    signal,
    sampling_frequency:
      typeof body.sampling_frequency === "number"
        ? body.sampling_frequency
        : null,
    heart_rate: typeof body.heart_rate === "number" ? body.heart_rate : null,
  };
}

/**
 * Fetch one ECG waveform and hand it to the shared writer
 * (`@/lib/ecg/persist-recording`, also used by the Apple Health archive
 * importer and the live ingest). Idempotent: upserts on
 * `(userId, source, externalRecordingId)` so a re-sync overwrites the same
 * recording in place rather than inserting a duplicate. Returns `true` when a
 * waveform row was written, `false` when the recording carried no usable
 * signal (nothing to store). Throws on an upstream / persist error so the
 * caller can warn without failing the verdict ingest.
 */
async function captureEcgWaveform(params: {
  userId: string;
  accessToken: string;
  signalId: number;
  externalRecordingId: string;
  recordedAt: Date;
  classification: RhythmClassification;
  measurementId: string | null;
}): Promise<boolean> {
  const signal = await fetchWithingsHeartSignal(
    params.accessToken,
    params.signalId,
  );
  if (!signal || !signal.signal || signal.signal.length === 0) {
    return false;
  }

  const samples = signal.signal;
  const samplingFrequency =
    typeof signal.sampling_frequency === "number" &&
    Number.isFinite(signal.sampling_frequency) &&
    signal.sampling_frequency > 0
      ? Math.round(signal.sampling_frequency)
      : 0;
  const averageHeartRate =
    typeof signal.heart_rate === "number" && Number.isFinite(signal.heart_rate)
      ? Math.round(signal.heart_rate)
      : null;

  // Encryption, the derived counts, the upsert and the duplicate rule are the
  // shared writer's job; `userId` is the integration owner narrowed by the
  // caller, never a client field.
  await persistEcgRecording(
    {
      userId: params.userId,
      source: "WITHINGS",
      externalRecordingId: params.externalRecordingId,
      recordedAt: params.recordedAt,
      samples,
      samplingFrequency,
      averageHeartRate,
      rhythmClassification: params.classification,
      measurementId: params.measurementId,
    },
    prisma,
  );

  return true;
}

/**
 * How long a recording without a stored curve is asked for again, counted
 * from its first sync or from the connection, whichever is newer: a strip
 * Withings has not finished yet, or a fetch that failed. After that it has
 * none to give, until Withings is disconnected and connected again.
 */
const WAVEFORM_RETRY_MS = 2 * 24 * 60 * 60 * 1000;

/** The recordings of this read that are already stored, by their two keys. */
async function readStoredEcg(userId: string, entries: WithingsHeartEntry[]) {
  const signalIds = entries.map((e) => signalKey(e));
  const [events, strips] = await Promise.all([
    prisma.measurement.findMany({
      where: {
        userId,
        type: ECG_TYPE,
        source: "WITHINGS",
        externalId: { in: signalIds.map((id) => ecgExternalId(userId, id)) },
      },
      select: {
        id: true,
        externalId: true,
        rhythmClassification: true,
        measuredAt: true,
        createdAt: true,
      },
    }),
    prisma.ecgRecording.findMany({
      where: {
        userId,
        source: "WITHINGS",
        externalRecordingId: { in: signalIds },
      },
      select: {
        id: true,
        externalRecordingId: true,
        rhythmClassification: true,
        measurementId: true,
      },
    }),
  ]);
  return {
    events: new Map(events.map((e) => [e.externalId, e])),
    strips: new Map(strips.map((s) => [s.externalRecordingId, s])),
  };
}

function signalKey(entry: WithingsHeartEntry): string {
  return String(entry.ecg?.signalid ?? `ts-${entry.timestamp}`);
}

function ecgExternalId(userId: string, signalId: string): string {
  return `withings:ecg:${userId}:${signalId}`;
}

/**
 * Store what the read holds beyond the record: a new recording, a changed
 * verdict, a curve still missing. The list always reaches back 30 days and
 * runs every hour, so a recording already stored as Withings sends it is left
 * alone: writing it again fetched every curve anew each hour and refolded the
 * rollups for nothing.
 */
async function writeEcgEntries(
  userId: string,
  accessToken: string,
  entries: WithingsHeartEntry[],
  now: Date,
  connectedAt: Date | undefined,
) {
  const stored = await readStoredEcg(userId, entries);
  let waveformsCaptured = 0;
  const touched: Array<{ type: MeasurementType; measuredAt: Date }> = [];
  let sourceWriteError: { cause: unknown } | null = null;
  for (const entry of entries) {
    const classification = mapWithingsAfib(entry.ecg?.afib);
    if (!classification) {
      // Not an ECG entry (or no afib verdict) — skip silently.
      continue;
    }
    const measuredAt = new Date(entry.timestamp * 1000);
    const externalId = ecgExternalId(userId, signalKey(entry));
    const prior = stored.events.get(externalId);

    let measurementId = prior?.id ?? null;
    if (
      prior?.rhythmClassification !== classification ||
      prior.measuredAt.getTime() !== measuredAt.getTime()
    ) {
      try {
        const row = await prisma.measurement.upsert({
          where: {
            userId_type_source_externalId: {
              userId,
              type: ECG_TYPE,
              source: "WITHINGS",
              externalId,
            },
          },
          create: {
            userId,
            type: ECG_TYPE,
            value: 1,
            unit: ECG_UNIT,
            measuredAt,
            source: "WITHINGS",
            externalId,
            rhythmClassification: classification,
          },
          update: {
            // The recording's value is fixed at 1; only the verdict can change if
            // Withings re-classifies a signal. Overwrite it in place.
            rhythmClassification: classification,
            measuredAt,
            syncVersion: { increment: 1 },
          },
          select: { id: true },
        });
        measurementId = row.id;
        touched.push({ type: ECG_TYPE, measuredAt });
      } catch (err) {
        getEvent()?.addWarning(
          `withings ecg: failed to upsert recording (${classification}, ${measuredAt.toISOString()}): ${err}`,
        );
        sourceWriteError ??= { cause: err };
        continue;
      }
    }

    // v1.19.0 — capture the full waveform. Only a recording with a numeric
    // `signalid` can be fetched (the `ts-` fallback has no signal to GET). A
    // waveform-fetch / persist failure never fails the verdict ingest — the
    // EVENT row already landed above.
    const numericSignalId = entry.ecg?.signalid;
    if (typeof numericSignalId !== "number") continue;
    const strip = stored.strips.get(String(numericSignalId));
    try {
      if (strip) {
        // The curve is final; its verdict and its link follow the event.
        if (
          strip.rhythmClassification !== classification ||
          strip.measurementId !== measurementId
        ) {
          await prisma.ecgRecording.update({
            where: { id: strip.id },
            data: { rhythmClassification: classification, measurementId },
          });
        }
      } else if (
        !prior ||
        now.getTime() -
          Math.max(prior.createdAt.getTime(), connectedAt?.getTime() ?? 0) <
          WAVEFORM_RETRY_MS
      ) {
        const captured = await captureEcgWaveform({
          userId,
          accessToken,
          signalId: numericSignalId,
          externalRecordingId: String(numericSignalId),
          recordedAt: measuredAt,
          classification,
          measurementId,
        });
        if (captured) waveformsCaptured++;
      }
    } catch (err) {
      getEvent()?.addWarning(
        `withings ecg: failed to capture waveform for signal ${numericSignalId}: ${err}`,
      );
    }
  }
  return { touched, waveformsCaptured, sourceWriteError };
}

/**
 * Sync ECG / AFib recordings for a single user. Always walks at least the
 * trailing 30 days and widens that catch-up to include an older webhook source
 * window when supplied. Writes
 * one `IRREGULAR_RHYTHM_NOTIFICATION` row per ECG recording tagged with the
 * device's AFib verdict. Returns the number of new or changed rows.
 *
 * Park behaviour mirrors the other Withings syncs — a connection at
 * `error_reauth` short-circuits before the upstream call.
 */
export async function syncUserEcg(
  userId: string,
  options: { startdate?: number; enddate?: number } = {},
): Promise<number> {
  if (await isReauthRequired(userId, "withings")) {
    getEvent()?.addWarning(
      `withings ecg sync skipped for ${userId}: parked at error_reauth`,
    );
    return 0;
  }

  const tokenInfo = await getValidToken(userId);
  if (!tokenInfo) {
    if (await isReauthRequired(userId, "withings")) return 0;
    const connection = await prisma.withingsConnection.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!connection) return 0;
    throw new Error("Withings ECG token unavailable");
  }

  const now = new Date();
  const { startUnix, endUnix } = ecgReadWindow(options, now);

  // Withings API plans (2026-10-12): ECG signals and the AFib verdicts are
  // Advanced Biomarkers. On the free plan the Heart endpoints answer 277; that
  // is remembered, and the leg stays quiet until the weekly re-probe asks again.
  const planRow = await prisma.withingsConnection.findUnique({
    where: { userId },
    select: { apiPlanState: true, createdAt: true },
  });
  const ecgPlan = parseWithingsApiPlanState(planRow?.apiPlanState).ecg;
  const ecgRefused = (ecgPlan?.unavailable.length ?? 0) > 0;
  const ecgReprobe = isPlanReprobeDue(ecgPlan, now);
  if (ecgRefused && !ecgReprobe) {
    annotate({ meta: { withings_ecg_skipped: "api_plan" } });
    await recordSyncSuccess(userId, "withings", { leg: WITHINGS_LEG_ECG });
    return 0;
  }

  let entries: WithingsHeartEntry[];
  try {
    entries = await fetchWithingsHeartList(
      tokenInfo.accessToken,
      startUnix,
      endUnix,
    );
  } catch (err) {
    if (isPlanGatedError(err)) {
      await rememberEcgPlan(userId, ["heart"], now);
      annotate({ meta: { withings_ecg_skipped: "api_plan" } });
      await recordSyncSuccess(userId, "withings", { leg: WITHINGS_LEG_ECG });
      return 0;
    }
    // The Heart List endpoint rides the user.metrics scope, so a 403 here is a
    // genuine token-revoked / reauth case rather than the activity-scope skip
    // the sleep/activity syncs guard against.
    const withingsStatus =
      err instanceof WithingsApiError ? err.withingsStatus : undefined;
    if (withingsStatus === 403) {
      await recordSyncFailure({
        userId,
        integration: "withings",
        kind: "reauth_required",
        message: err instanceof Error ? err.message : String(err),
        errorCode: "403",
        leg: WITHINGS_LEG_ECG,
      });
      throw err;
    }
    await recordWithingsSyncFailure(userId, err, WITHINGS_LEG_ECG);
    throw err;
  }

  // A re-probe the plan now accepts: forget the refusal.
  if (ecgRefused) await rememberEcgPlan(userId, [], now);

  // Recordings the person keeps out of the sync are not written.
  const { kept: allowed } = await withoutExcludedReadings(
    prisma,
    entries,
    (entry) => ({
      userId,
      source: "WITHINGS",
      type: ECG_TYPE,
      measuredAt: new Date(entry.timestamp * 1000),
    }),
  );
  const { touched, waveformsCaptured, sourceWriteError } =
    await writeEcgEntries(
      userId,
      tokenInfo.accessToken,
      allowed,
      now,
      planRow?.createdAt,
    );
  const imported = touched.length;

  annotate({
    action: { name: "withings.ecg.sync" },
    meta: {
      withings_ecg_verdicts_imported: imported,
      withings_ecg_waveforms_captured: waveformsCaptured,
    },
  });

  // Refresh the persistent rollup tier for every distinct (type, day) touched,
  // then drop the per-metric assessment caches the new events dirty.
  await afterProviderWrite({ userId, provider: "withings ecg", touched });

  if (sourceWriteError) {
    await recordWithingsSyncFailure(
      userId,
      sourceWriteError.cause,
      WITHINGS_LEG_ECG,
    );
    throw sourceWriteError.cause;
  }

  await recordSyncSuccess(userId, "withings", { leg: WITHINGS_LEG_ECG });
  return imported;
}

/**
 * The Unix-second window the Heart List is read over: the backfill window up
 * to now, widened to a provider-named window (a webhook's `startdate` /
 * `enddate`) when that one is well-formed.
 */
function ecgReadWindow(
  options: { startdate?: number; enddate?: number },
  now: Date,
): { startUnix: number; endUnix: number } {
  const defaultStartUnix = Math.floor(
    (now.getTime() - ECG_BACKFILL_DAYS * 24 * 60 * 60 * 1000) / 1000,
  );
  const defaultEndUnix = Math.floor(now.getTime() / 1000);
  const hasProviderWindow =
    Number.isSafeInteger(options.startdate) &&
    Number.isSafeInteger(options.enddate) &&
    options.startdate! >= 0 &&
    options.startdate! <= options.enddate!;
  return {
    startUnix: hasProviderWindow
      ? Math.min(defaultStartUnix, options.startdate!)
      : defaultStartUnix,
    endUnix: hasProviderWindow
      ? Math.max(defaultEndUnix, options.enddate!)
      : defaultEndUnix,
  };
}

async function rememberEcgPlan(
  userId: string,
  unavailable: string[],
  now: Date,
): Promise<void> {
  try {
    await persistWithingsPlanLeg(userId, "ecg", {
      unavailable,
      checkedAt: now.toISOString(),
    });
  } catch (err) {
    getEvent()?.addWarning(`withings ecg: plan state write failed: ${err}`);
  }
}
