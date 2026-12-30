/**
 * Time one Android Health Connect batch (`ingestHealthConnectBatch`, the body
 * of `POST /api/health-connect/batch`) against the seeded large account, per
 * stage, the way a first import sends it.
 *
 *   DATABASE_URL=postgresql://… ENCRYPTION_KEYS=… ENCRYPTION_ACTIVE_KEY_ID=… \
 *   NODE_OPTIONS=--max-old-space-size=524 \
 *   pnpm dlx tsx scripts/bench/hc-batch.ts [--user bench-large] [--rounds 5] \
 *     [--history 800000] [--out scripts/bench/results/<label>]
 *
 * Seed the account first (`seed-large-account.ts`, see
 * docs/contributing/benchmarks.md). Never point this at a database that holds
 * real data: it writes Health Connect rows under the bench user, removes its
 * own at the start and at the end, and first seeds a Health Connect history
 * of `--history` heart-rate rows (800,000 by default, about a heavy first
 * import) under random record ids, which it keeps for the next run.
 *
 * The shapes, each sent `--rounds` times over fresh, walking-back windows,
 * as the first import walks back:
 *
 *   - `heart-rate`: 500 heart-rate records of ten samples five seconds
 *     apart, seven hours of recent (raw) heart rate, 5,000 rows;
 *   - `hourly-pulse`: 500 hourly heart-rate means from past the raw window;
 *   - `hourly-changed`: the `hourly-pulse` batch of the round before with
 *     every mean moved, 500 updates;
 *   - `mixed`: oxygen saturation, resting heart rate, HRV, weight, sleep
 *     sessions with their stages, meals and daily totals, 500 items;
 *   - `resend`: the `mixed` batch of the round before, sent again (a retry);
 *   - `heart-rate-again`: the `heart-rate` batch of the round before, sent
 *     again with the watch named, as a re-pair's first import sends records
 *     stored before the device travelled: every row exists, every row
 *     learns its origin.
 *
 * Every batch goes through the route's own write path
 * (`ingestHealthConnectBatch`); admission, idempotency and the token stamp
 * are left out, they cost a few statements. No queue runs in this process,
 * so the WEEK, MONTH and YEAR rollup jobs a batch enqueues are skipped; each
 * is one row in the queue table, and their work runs in the worker anyway.
 * The DAY rollup a batch folds inline is measured.
 *
 * Output: a table on stdout, and with `--out` the same as `<out>.md` plus
 * every number as `<out>.json`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { prisma } from "@/lib/db";
import { ingestHealthConnectBatch } from "@/lib/health-connect/batch";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const USER_ID = arg("user", "bench-large");
const ROUNDS = Number(arg("rounds", "5"));
const OUT = arg("out", "");
const HISTORY = Number(arg("history", "800000"));
const TZ = "Europe/Berlin";
const DAY = 86_400_000;
const PKG = "com.sec.android.app.shealth";

let seq = 0;
/** A deterministic record id of the shape Health Connect uses. */
function uuid(): string {
  seq += 1;
  const hex = seq.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

const iso = (ms: number) => new Date(ms).toISOString();

/**
 * 5,000 recent heart-rate samples ending `endMs`, one every five seconds as
 * a watch records them, in 500 records of ten: about seven hours.
 */
function heartRateBatch(endMs: number) {
  const records = [];
  const start0 = endMs - 5000 * 5000;
  for (let r = 0; r < 500; r++) {
    const start = start0 + r * 50_000;
    const samples = [];
    for (let s = 0; s < 10; s++) {
      samples.push({
        time: iso(start + s * 5000),
        bpm: 55 + ((r * 7 + s * 3) % 45),
      });
    }
    records.push({
      id: uuid(),
      package: PKG,
      type: "HeartRateRecord",
      start: iso(start),
      end: iso(start + 50_000),
      samples,
    });
  }
  return { records, aggregates: [] };
}

/** 500 hourly means, about three weeks, ending at local day `endDay`. */
function hourlyBatch(endMs: number) {
  const aggregates = [];
  for (let h = 0; h < 500; h++) {
    const at = new Date(endMs - (500 - h) * 3_600_000);
    const hour = at.toISOString().slice(0, 13);
    aggregates.push({
      metric: "HEART_RATE_BPM",
      hour,
      zoneOffsetSeconds: 3600,
      avg: 60 + (h % 30),
      min: 50 + (h % 10),
      max: 90 + (h % 40),
    });
  }
  return { records: [], aggregates };
}

/** A week of everything else a phone holds, 500 items. */
function mixedBatch(endMs: number) {
  const records: Array<Record<string, unknown>> = [];
  const aggregates: Array<Record<string, unknown>> = [];
  const from = endMs - 7 * DAY;
  const instant = (type: string, at: number, fields: object) =>
    records.push({ id: uuid(), package: PKG, type, time: iso(at), fields });
  for (let i = 0; i < 200; i++) {
    instant("OxygenSaturationRecord", from + i * 3_000_000, {
      percentage: 93 + (i % 6),
    });
  }
  for (let i = 0; i < 60; i++) {
    instant("HeartRateVariabilityRmssdRecord", from + i * 10_000_000 + 7, {
      heart_rate_variability_millis: 30 + (i % 40),
    });
  }
  for (let d = 0; d < 7; d++) {
    instant("RestingHeartRateRecord", from + d * DAY + 6 * 3_600_000, {
      beats_per_minute: 52 + d,
    });
    instant("WeightRecord", from + d * DAY + 7 * 3_600_000, {
      weight: 80_000 + d * 100,
    });
    // A night of 24 stages.
    const night = from + d * DAY + 22 * 3_600_000;
    const stages = [];
    for (let s = 0; s < 24; s++) {
      stages.push({
        start: iso(night + s * 1_200_000),
        end: iso(night + (s + 1) * 1_200_000),
        stage: [1, 4, 5, 6][s % 4],
      });
    }
    records.push({
      id: uuid(),
      package: PKG,
      type: "SleepSessionRecord",
      start: iso(night),
      end: iso(night + 24 * 1_200_000),
      stages,
    });
    for (const metric of [
      "STEPS_COUNT_TOTAL",
      "ACTIVE_CALORIES_TOTAL",
      "DISTANCE_TOTAL",
      "FLOORS_CLIMBED_TOTAL",
      "HYDRATION_VOLUME_TOTAL",
    ]) {
      aggregates.push({
        metric,
        day: new Date(from + d * DAY).toISOString().slice(0, 10),
        value: 1_000 + d * 17,
      });
    }
  }
  while (records.length + aggregates.length < 500) {
    const i = records.length;
    const start = from + (i % 7) * DAY + 12 * 3_600_000 + i * 1000;
    records.push({
      id: uuid(),
      package: "com.myfitnesspal.android",
      type: "NutritionRecord",
      start: iso(start),
      end: iso(start + 900_000),
      name: "Meal",
      mealType: 1 + (i % 4),
      fields: { energy: 400_000, protein: 20, total_carbohydrate: 50 },
    });
  }
  return { records, aggregates };
}

/** Every row this script writes carries an id under this prefix. */
const OWN_PREFIX = "hc:00000000-0000-4000-8000-";

/**
 * Remove the rows this script wrote, and only those: a seeded history of
 * Health Connect rows (`--history`) stays, as a re-pair finds it.
 */
async function removeOwnRows() {
  await prisma.measurement.deleteMany({
    where: {
      userId: USER_ID,
      source: "HEALTH_CONNECT",
      OR: [
        { externalId: { startsWith: OWN_PREFIX } },
        { externalId: { startsWith: "stats:" } },
      ],
    },
  });
  await prisma.mealEntry.deleteMany({
    where: { userId: USER_ID, source: "HEALTH_CONNECT" },
  });
}

/**
 * A history of Health Connect heart rate the size of a heavy first import,
 * under random record ids as Health Connect mints them, so the indexes keyed
 * on the external id are as large and as scattered as on such an account.
 * Two years back from a year ago, clear of the windows the batches write.
 */
async function seedHistory(rows: number) {
  const have = await prisma.measurement.count({
    where: {
      userId: USER_ID,
      source: "HEALTH_CONNECT",
      externalId: { startsWith: "hc:" },
      NOT: { externalId: { startsWith: OWN_PREFIX } },
    },
  });
  if (have >= rows) return;
  await prisma.$executeRawUnsafe(
    `INSERT INTO measurements (id, user_id, type, value, unit, source, measured_at,
        external_id, sync_version, created_at, updated_at)
     SELECT 'hchist' || g, $1, 'PULSE'::measurement_type, 50 + (g % 50), 'bpm',
            'HEALTH_CONNECT'::measurement_source,
            now() - interval '365 days' - (g * interval '75 seconds'),
            'hc:' || gen_random_uuid() || ':' || (g % 10), 1, now(), now()
       FROM generate_series($2::int, $3::int) AS g`,
    USER_ID,
    have + 1,
    rows,
  );
  await prisma.$executeRawUnsafe(`ANALYZE measurements`);
}

type Row = {
  shape: string;
  round: number;
  ms: number;
  rows: number;
  timings: Record<string, number>;
};

async function send(
  shape: string,
  round: number,
  body: { records: unknown[]; aggregates: unknown[] },
): Promise<Row> {
  const started = performance.now();
  const outcome = await ingestHealthConnectBatch({
    userId: USER_ID,
    timezone: TZ,
    records: body.records,
    aggregates: body.aggregates,
    deletes: [],
    phone: { deviceId: "bench-phone", model: null, pairedAt: new Date(0) },
    leavesOut: () => false,
  });
  const ms = performance.now() - started;
  if (outcome.rejected > 0) throw new Error(`${shape}: rejected items`);
  return {
    shape,
    round,
    ms: Math.round(ms),
    rows: outcome.stats.rowsWritten,
    timings: outcome.stats.timingsMs,
  };
}

async function main() {
  const user = await prisma.user.findUnique({ where: { id: USER_ID } });
  if (!user) throw new Error(`No user ${USER_ID}: run the seed first`);
  await prisma.user.update({
    where: { id: USER_ID },
    data: { timezone: TZ, modulePreferencesJson: { nutrients: true } },
  });
  await removeOwnRows();
  if (HISTORY > 0) await seedHistory(HISTORY);
  const now = Date.now();
  const results: Row[] = [];
  let lastMixed: ReturnType<typeof mixedBatch> | null = null;
  let lastHeart: ReturnType<typeof heartRateBatch> | null = null;
  let lastHourly: ReturnType<typeof hourlyBatch> | null = null;
  for (let round = 0; round < ROUNDS; round++) {
    // Walk back, as the first import does: heart rate seven hours a round
    // (a dense day fills up over three or four batches), the rest a week.
    const heart = heartRateBatch(now - DAY - round * 5000 * 5000);
    results.push(await send("heart-rate", round, heart));
    if (lastHeart) {
      results.push(
        await send("heart-rate-again", round, {
          records: lastHeart.records.map((r) => ({
            ...r,
            device: { manufacturer: "samsung", model: "SM-R960" },
          })),
          aggregates: [],
        }),
      );
    }
    lastHeart = heart;
    const hourly = hourlyBatch(now - 100 * DAY - round * 500 * 3_600_000);
    results.push(await send("hourly-pulse", round, hourly));
    if (lastHourly) {
      // The same hours with another mean: every row is an update.
      results.push(
        await send("hourly-changed", round, {
          records: [],
          aggregates: lastHourly.aggregates.map((a) => ({
            ...a,
            avg: a.avg + 1,
          })),
        }),
      );
    }
    lastHourly = hourly;
    const mixed = mixedBatch(now - 30 * DAY - round * 7 * DAY);
    results.push(await send("mixed", round, mixed));
    if (lastMixed) results.push(await send("resend", round, lastMixed));
    lastMixed = mixed;
  }
  await removeOwnRows();

  const shapes = [...new Set(results.map((r) => r.shape))];
  const median = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)] ?? 0;
  };
  const stageNames = [
    ...new Set(results.flatMap((r) => Object.keys(r.timings))),
  ];
  const lines = [
    `| shape | batches | median ms | max ms | rows | ${stageNames.join(" | ")} |`,
    `| --- | --- | --- | --- | --- | ${stageNames.map(() => "---").join(" | ")} |`,
  ];
  for (const shape of shapes) {
    const rows = results.filter((r) => r.shape === shape);
    lines.push(
      `| ${shape} | ${rows.length} | ${median(rows.map((r) => r.ms))} | ${Math.max(...rows.map((r) => r.ms))} | ${median(rows.map((r) => r.rows))} | ${stageNames
        .map((s) => median(rows.map((r) => r.timings[s] ?? 0)))
        .join(" | ")} |`,
    );
  }
  const heap = (await import("node:v8")).getHeapStatistics();
  const header = `Heap limit ${Math.round(heap.heap_size_limit / 1048576)} MB, ${ROUNDS} rounds, stage columns are medians in ms.`;
  const table = [header, "", ...lines].join("\n");
  console.log(table);
  if (OUT) {
    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(`${OUT}.md`, `${table}\n`);
    writeFileSync(`${OUT}.json`, `${JSON.stringify(results, null, 2)}\n`);
  }
  await prisma.$disconnect();
}

main().catch(async (err: unknown) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
