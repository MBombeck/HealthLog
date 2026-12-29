/**
 * v1.11.1 — source-aware SQL collapse helpers.
 *
 * The rollup writer mints one row per (type, day, source); the live
 * measurement reads see one raw row per reading. For overlapping standard
 * vitals (e.g. WHOOP + Apple Watch resting heart rate) both the rollup
 * all-time aggregate and the live 90-day aggregates must resolve to the
 * source-priority ladder's canonical source per (type, day) before composing,
 * or a dual-source user double-counts / blends two devices.
 *
 * `collapseRollupRowsBySource` does this in application code for the row-by-row
 * readers. These helpers do the equivalent IN SQL so the slim slice + the
 * comprehensive aggregator + the live `/api/measurements` fallback keep their
 * single-round-trip `GROUP BY type` shape (no six-figure row transfer).
 *
 * Every spliced literal is a closed-enum value (`MeasurementType` /
 * `MeasurementSource`) asserted against `/^[A-Z0-9_]+$/`, the same whitelist
 * convention the rollup writer uses for its date-trunc + type-list splices.
 * The user id is always passed as a bound parameter, never spliced.
 */
import { Prisma } from "@/generated/prisma/client";
import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import { assertInstantSql } from "@/lib/analytics/request-clock-sql";
import { CUMULATIVE_HK_TYPES } from "@/lib/measurements/apple-health-mapping";
import { metricKeyForType } from "@/lib/measurements/cumulative-day-sum";
import { PAP_TYPES } from "@/lib/sleep/pap-nights";
import { readingWallText } from "@/lib/tz/reading-zone-sql";
import {
  getSourceLadder,
  parseSourcePriority,
} from "@/lib/validations/source-priority";

/**
 * Measurement types that carry a source-priority ladder — the overlapping
 * vitals plus the cumulative metrics. Single-source types are intentionally
 * absent: they only ever have one source per (type, day), so the collapse is
 * a no-op for them and they fall into the CASE's ELSE branch.
 */
export const RANKED_TYPES: readonly MeasurementType[] = [
  "RESTING_HEART_RATE",
  "HEART_RATE_VARIABILITY",
  // v1.42 (#1110) — the `hrvRmssd` ladder.
  "HRV_RMSSD",
  "RESPIRATORY_RATE",
  "OXYGEN_SATURATION",
  "BODY_TEMPERATURE",
  "SKIN_TEMPERATURE",
  "WEIGHT",
  "BODY_FAT",
  "BLOOD_PRESSURE_SYS",
  "BLOOD_PRESSURE_DIA",
  "PULSE",
  "VO2_MAX",
  "RECOVERY_SCORE",
  // v1.18.10 — STRESS_SCORE carries a source-priority ladder (`stress`)
  // so the SQL collapse ranks a future device-native producer above the
  // COMPUTED proxy deterministically. No-op until a second producer lands.
  "STRESS_SCORE",
  // Garmin's day scores and the bridged training figures.
  "BODY_BATTERY",
  "STRESS_LEVEL",
  "TRAINING_READINESS",
  "ACUTE_TRAINING_LOAD",
  "SLEEP_DURATION",
  "ACTIVITY_STEPS",
  "ACTIVE_ENERGY_BURNED",
  "BASAL_ENERGY_BURNED",
  "WALKING_RUNNING_DISTANCE",
  "FLIGHTS_CLIMBED",
  ...PAP_TYPES,
];

/** Whether `type` carries a source ladder a day read can pick by. */
export function isSourceRankedType(type: MeasurementType): boolean {
  return RANKED_TYPES.includes(type) && metricKeyForType(type) !== null;
}

// Enum members can carry digits (e.g. VO2_MAX, BLOOD_PRESSURE_SYS) — allow
// 0-9 so the whitelist doesn't reject a legitimate closed-enum value.
const ENUM_RE = /^[A-Z0-9_]+$/;
function assertEnumLiteral(value: string): string {
  if (!ENUM_RE.test(value)) {
    throw new Error(`unsafe enum literal for SQL splice: ${value}`);
  }
  return value;
}

/**
 * Build a SQL CASE expression mapping `(typeCol, sourceCol)` to an integer
 * rank where 0 = the highest-priority source on that type's ladder. A source
 * absent from a type's ladder — and every row of a type without a ladder —
 * gets rank 90 so a deterministic tiebreak (`source` name, or `count DESC`
 * where available) decides. Resolves the user's `sourcePriorityJson` ladders;
 * `null` yields the default ladders.
 */
export function buildSourceRankCase(
  priorityJson: unknown,
  typeCol: string,
  sourceCol: string,
): string {
  const resolved = parseSourcePriority(priorityJson);
  const branches: string[] = [];
  for (const type of RANKED_TYPES) {
    const metricKey = metricKeyForType(type);
    if (!metricKey) continue;
    const ladder = getSourceLadder(resolved, metricKey);
    if (ladder.length === 0) continue;
    const whens = ladder
      .map((source, i) => `WHEN '${assertEnumLiteral(source)}' THEN ${i}`)
      .join(" ");
    branches.push(
      `WHEN ${typeCol} = '${assertEnumLiteral(type)}' THEN ` +
        `(CASE ${sourceCol} ${whens} ELSE 90 END)`,
    );
  }
  if (branches.length === 0) return "90";
  return `CASE ${branches.join(" ")} ELSE 90 END`;
}

/**
 * The order one day's sources are picked in, first one wins: the ladder rank,
 * then the source name. For a summed type (steps, energy, distance) a source
 * whose day adds up to nothing comes after every source that counted
 * something: a phone reporting 0 for a day it lay in a drawer must not hide
 * the 8,000 steps the watch counted. With no source above 0 the ladder decides
 * as ever, and the day is 0.
 *
 * Every SQL reader of a summed type picks through here, so the per-day chart,
 * the day totals, the tiles and the rollup tier pick by one rule;
 * `pickCanonicalSourceRows` and `collapseRollupRowsBySource` are the
 * in-memory twins. `value` is the caller's own SQL for what the row counted:
 * the day's total, the mean of a rollup day, or a single reading. Day sums are
 * never negative, so a day is empty exactly when each of its readings is 0,
 * and a pick over raw rows needs no second fold.
 *
 * The ladder comes as the person's `priorityJson`, or as a `rank` CASE already
 * built over the columns of `alias`.
 *
 * The day itself is the caller's to cut. A reader that names one day of a
 * summed type cuts it on the reading's own clock (`cumulative-day-totals.ts`):
 * over a UTC day the empty-day step would pass a phone's 0 for today over for
 * the watch's total of yesterday. The DAY rollup tier picks over UTC days, so
 * no surface that shows one day's total of a summed type reads it there.
 */
export function canonicalSourceOrderSql(
  opts: ({ rank: string } | { priorityJson: unknown }) & {
    /** Alias of the rows ordered; none for unqualified columns. */
    alias?: string;
    value: string;
    /** Set when every row is of this type; the check on `type` then goes. */
    onlyType?: MeasurementType;
  },
): string {
  const { alias, onlyType } = opts;
  if (alias !== undefined && !ALIAS.test(alias)) {
    throw new Error(`invalid alias: ${alias}`);
  }
  const col = (name: string) => (alias ? `${alias}."${name}"` : `"${name}"`);
  const rank =
    "rank" in opts
      ? opts.rank
      : buildSourceRankCase(opts.priorityJson, col("type"), col("source"));
  const ladder = `(${rank}), ${col("source")}::text`;
  if (onlyType !== undefined && !CUMULATIVE_HK_TYPES.has(onlyType)) {
    return ladder;
  }
  const summed =
    onlyType === undefined
      ? `${col("type")} IN (${SUMMED_TYPE_LIST}) AND `
      : "";
  return `(CASE WHEN ${summed}${opts.value} = 0 THEN 1 ELSE 0 END), ${ladder}`;
}

/**
 * The source ladder a day read of `type` picks by, best first, from the
 * user's `sourcePriorityJson` (`null` for the default ladders). Empty for a
 * type without a ladder: its days have one producer and nothing to pick.
 */
export function sourceLadderOfType(
  type: MeasurementType,
  priorityJson: unknown,
): readonly MeasurementSource[] {
  const metricKey = metricKeyForType(type);
  if (metricKey === null || !RANKED_TYPES.includes(type)) return [];
  return getSourceLadder(parseSourcePriority(priorityJson), metricKey);
}

/**
 * A SQL rank of `sourceCol` on `type`'s ladder: 0 for the best source, 90 for
 * a source off the ladder, so the source name breaks the tie as it does in
 * `canonicalMeasurementsCte`. `null` for a type without a ladder. The
 * literals are closed-enum values asserted against a fixed pattern before
 * they are spliced; `sourceCol` is the caller's own column reference.
 */
export function sourceRankOfTypeSql(
  type: MeasurementType,
  priorityJson: unknown,
  sourceCol: string,
): string | null {
  const ladder = sourceLadderOfType(type, priorityJson);
  if (ladder.length === 0) return null;
  const whens = ladder
    .map((source, i) => `WHEN '${assertEnumLiteral(source)}' THEN ${i}`)
    .join(" ");
  return `CASE ${sourceCol}::text ${whens} ELSE 90 END`;
}

const INTERVAL_RE = /^\d+ (day|days|month|months|year|years)$/;
function assertInterval(value: string): string {
  if (!INTERVAL_RE.test(value)) {
    throw new Error(`unsafe interval literal for SQL splice: ${value}`);
  }
  return value;
}

/**
 * A trailing window: the readings from the instant `from` on, or from
 * `interval` before it when one is given.
 */
export interface CanonicalWindow {
  from: string;
  interval?: string;
}

/**
 * Build the canonical-source SELECT body — the raw `measurements` rows
 * restricted to the ladder-winning source per (type, day) — WITHOUT the
 * outer `( … ) m` alias wrapper. One scan reads the window's rows; a window
 * function names each (type, day)'s canonical source on every row, and the
 * rows of any other source are dropped.
 *
 * Use this when the same canonical set must be referenced more than once in
 * one statement (e.g. a `window_stats` CTE plus the outer aggregate): bind it
 * once via `WITH cm AS (${canonicalMeasurementsCte(...)})` and select
 * `FROM cm m` everywhere, so the pick runs once rather than per reference.
 * For the single-reference case use `canonicalMeasurementsFrom`, which wraps
 * this body in the alias.
 *
 * The rows carry every `measurements` column plus `canonical_source`, the
 * picked source (equal to `source` on every row that survives). Readers
 * select the columns they need, so the extra one never reaches them.
 *
 * The user id is bound as `$1`. `rankUnqualified` must be a CASE built with
 * unqualified `"type"`/`"source"` columns. `window`, when given, scopes the
 * scan to the readings from `from` on, or from `interval` (e.g. `"90 days"`,
 * whitelisted) before it. `from` is an instant the caller took
 * (`boundInstantSql` or `instantLiteralSql`, see `request-clock-sql.ts`), the
 * request's `now` for a trailing window, so the cut runs on the caller's
 * clock and never on the database's. `onlyType`, when given, scopes the scan
 * to that one metric.
 *
 * The day is the UTC day, the grain of the DAY rollup tier this set stands in
 * for. A read of one summed type is cut into local days instead, the days its
 * totals are named by: each reading's own zone first, then `timeZone`, the
 * account's. A client adds those readings up per local day, and a phone
 * stamping midnight beside a watch stamping noon would otherwise put both
 * sources on one day.
 *
 * The pick is the first source of the day in `canonicalSourceOrderSql`'s order
 * (rank, then source name, an empty summed day last), the same order the
 * `DISTINCT ON` readers use, over the same rows, so every (type, day) keeps
 * the same source; `tests/integration/canonical-source-pick-parity.test.ts`
 * holds the `DISTINCT ON` statement as its reference.
 *
 * Why no join: the earlier shape grouped the window to `(type, day, source)`,
 * picked per day with `DISTINCT ON`, and joined the picks back to the rows.
 * Whether that join ran as a hash join or as a nested loop that rescanned the
 * pick for every row was the planner's call, made from table statistics. On
 * a table without them (a new install, or an import still under the
 * autoanalyze threshold) it estimated one row and chose the nested loop: on a
 * 6,000-row fixture the all-time read took seconds, on a ten-year account it
 * ran past the statement timeout. A window over one scan has no such choice
 * to get wrong; `canonical-source-pick-unanalysed.test.ts` holds that.
 */
export function canonicalMeasurementsCte(
  rankUnqualified: string,
  window?: CanonicalWindow,
  onlyType?: MeasurementType,
  timeZone?: string,
): string {
  const bound = !window
    ? null
    : window.interval === undefined
      ? assertInstantSql(window.from)
      : `${assertInstantSql(window.from)} - INTERVAL '${assertInterval(window.interval)}'`;
  const since = bound ? `AND mm."measured_at" >= ${bound}` : "";
  const day =
    onlyType !== undefined && CUMULATIVE_HK_TYPES.has(onlyType)
      ? `date_trunc('day', ${readingWallText("mm", timeZone)})`
      : `date_trunc('day', mm."measured_at")`;
  // A single-type reader (a series for one metric) scopes the scan to that
  // type, so the pick reads one metric's rows instead of every row the user
  // has in the window.
  const typeOnly = onlyType
    ? `AND mm."type" = '${assertEnumLiteral(onlyType)}'::"measurement_type"`
    : "";
  return `
        SELECT w.*
        FROM (
          SELECT mm.*,
            FIRST_VALUE(mm."source") OVER (
              PARTITION BY mm."type", ${day}
              ORDER BY ${canonicalSourceOrderSql({
                rank: rankUnqualified,
                alias: "mm",
                value: 'mm."value"',
                onlyType,
              })}
            ) AS canonical_source
          FROM measurements mm
          WHERE mm."user_id" = $1
            AND mm."deleted_at" IS NULL
            ${since}
            ${typeOnly}
            AND ${oneExternalWriterPerHourText({
              alias: "mm",
              scope: `mm."user_id" = $1 ${since} ${typeOnly}`,
              types: onlyType ? [onlyType] : null,
            })}
        ) w
        WHERE w."source" = w.canonical_source`;
}

/**
 * Build a FROM-clause subquery (aliased `m`) that restricts raw `measurements`
 * to the canonical-source rows per (type, day): the ladder-winning source for
 * each day, and only that source's readings. Use it in place of
 * `FROM measurements m` so a live aggregate over an overlapping vital never
 * blends two devices — the same collapse the rollup readers apply, kept in
 * lockstep for live/rollup parity.
 *
 * The user id is bound as `$1`; `rankUnqualified`, `window`, `onlyType` and
 * `timeZone` are those of `canonicalMeasurementsCte`.
 */
export function canonicalMeasurementsFrom(
  rankUnqualified: string,
  window?: CanonicalWindow,
  onlyType?: MeasurementType,
  timeZone?: string,
): string {
  return `(${canonicalMeasurementsCte(rankUnqualified, window, onlyType, timeZone)}
      ) m`;
}

/**
 * One writer per hour for the summed day totals of `EXTERNAL` (#1940).
 *
 * Every `EXTERNAL` row carries the access token it arrived with
 * (`ingestTokenId`). Two bridges sending the same steps through two tokens
 * are two writers of one total, not two halves of it, so their readings must
 * not be added. But two tokens on one day are not always two copies: on the
 * day someone switches bridge apps, replaces a phone or adds a second token,
 * the old one sends until noon and the new one from noon on, and the day's
 * truth is the sum of both halves.
 *
 * The rule, therefore: per hour, not per day. Within one hour of one summed
 * type, the readings of one token are kept, the one with the larger total in
 * that hour, then the smaller token id; the kept hours add up to the day. A
 * bridge that double-reports overlaps the other hour by hour and is dropped;
 * a handover day keeps each token's own hours, so its halves add up. Within
 * an hour the larger total wins because two tokens of one source have no
 * priority between them (the ladder ranks sources, not tokens), and the
 * bridge that missed part of the hour reports less than the one that saw all
 * of it. The source pick (the ladder) runs afterwards and is unchanged.
 *
 * A whole-day total competes per day, never per hour. Some writers send the
 * day as one row (a `stats:<type>:<YYYY-MM-DD>` aggregate that the phone
 * overwrites as the day runs); that row sits in one hour and stands for all
 * of them, so an hourly contest let it win its own hour while another
 * token's samples kept the other 23, and the day read almost twice. So on a
 * day where any token sends such a row, the day is decided at day level:
 * every day-total token competes with its whole day, and the hourly tokens
 * compete together as one writer (their per-hour winners, summed). The
 * larger wins, for the same reason as within an hour; a tie goes to the day
 * total, then to the smaller token id. A day total is never added to another
 * token's hours. Days without a day total stay per hour.
 *
 * The day of that contest is the LOCAL day the row names, not a UTC day: a
 * day total belongs to the date in its external id, wherever its instant
 * lies (it is stored at the end of the day, which west of UTC is the next
 * UTC day), and an hourly reading belongs to the local day of its own zone,
 * or the account's when it has none. So a contest covers the 24 hours of a
 * local day, 23 or 25 on a daylight-saving change, in every zone. The
 * contest reads whole local days, whatever part of them the reader's scope
 * cuts: it widens the scope's span by two days on either side, so a refold
 * of one UTC day and a local-day view decide a day the same way.
 *
 * The hour is the UTC hour, which is the same hour on the local clock in
 * every zone with a whole-hour offset, so the rollup tier (UTC days) and the
 * local-day readers make the same pick and agree on every day they share.
 * A bridge that counts twice itself (phone and watch through one app) still
 * wins each hour against a correct one; separating those needs a ladder per
 * token, which is a feature of its own.
 *
 * Out of scope by design: a row without a token (written before tokens were
 * stored, or whose token row was deleted) is always kept, as before; other
 * sources are untouched; types that are not day sums are untouched, because
 * a mean of two writers is a different question.
 */

const ENUM_LITERAL = /^[A-Z0-9_]+$/;
const ALIAS = /^[a-z_]+$/;

/**
 * A whole-day total's external id, `stats:<type>:<YYYY-MM-DD>`; an hourly
 * aggregate (`...:<YYYY-MM-DD>T<HH>`) does not match. A closed literal.
 */
const DAY_TOTAL_ID_SQL = `'^stats:.+:[0-9]{4}-[0-9]{2}-[0-9]{2}$'`;
/** The named date of a day total, `NULL` for any other external id. */
const DAY_TOTAL_DATE_SQL = `'^stats:.+:([0-9]{4}-[0-9]{2}-[0-9]{2})$'`;

/** The summed day types as SQL enum literals, asserted before the splice. */
const SUMMED_TYPE_LIST = [...CUMULATIVE_HK_TYPES]
  .sort()
  .map((t) => {
    if (!ENUM_LITERAL.test(t))
      throw new Error(`invalid measurement type: ${t}`);
    return `'${t}'::"measurement_type"`;
  })
  .join(",");

/**
 * A row predicate over `alias`: false for a reading of a summed type that
 * belongs to an `EXTERNAL` token the rule above drops (another token's hour,
 * or another writer's day where a day total competes).
 *
 * `scope` is the row filter the reader applies (user, window, types), written
 * against `alias`. It is reused inside an uncorrelated subquery that reads
 * `measurements` under the same alias, so the pick sees the rows the reader
 * sees and the subquery runs once for the statement.
 */
export function oneExternalWriterPerHourSql(opts: {
  alias: string;
  scope: Prisma.Sql;
  /** The types the reader reads; none of them summed leaves the read as is. */
  types?: readonly MeasurementType[] | null;
}): Prisma.Sql {
  if (!ALIAS.test(opts.alias)) throw new Error(`invalid alias: ${opts.alias}`);
  if (opts.types && !opts.types.some((t) => CUMULATIVE_HK_TYPES.has(t))) {
    return Prisma.sql`TRUE`;
  }
  const a = Prisma.raw(opts.alias);
  const types = Prisma.raw(SUMMED_TYPE_LIST);
  const hour = Prisma.sql`date_trunc('hour', ${a}."measured_at")`;
  return Prisma.sql`(${a}."source" <> 'EXTERNAL'::"measurement_source"
    OR ${a}."ingest_token_id" IS NULL
    OR ${a}."type" NOT IN (${types})
    OR (${a}."type", ${hour}, ${a}."ingest_token_id") NOT IN (
      WITH bounds AS (
        SELECT ${a}."user_id",
          MIN(${a}."measured_at") - interval '2 days' AS lo,
          MAX(${a}."measured_at") + interval '2 days' AS hi
        FROM measurements ${a}
        WHERE ${opts.scope}
          AND ${a}."deleted_at" IS NULL
          AND ${a}."source" = 'EXTERNAL'::"measurement_source"
          AND ${a}."ingest_token_id" IS NOT NULL
          AND ${a}."type" IN (${types})
        GROUP BY 1
      )
      SELECT z."type", z.hour, z.token
      FROM (
        SELECT y.*,
          SUM(CASE WHEN NOT y.day_writer AND y.hour_rn = 1 THEN y.total END)
            OVER (PARTITION BY y."type", y.day) AS hourly_day,
          MAX(CASE WHEN y.day_writer THEN y.day_total END)
            OVER (PARTITION BY y."type", y.day) AS best_day_total,
          FIRST_VALUE(y.token) OVER (
            PARTITION BY y."type", y.day
            ORDER BY y.day_writer DESC, y.day_total DESC, y.token COLLATE "C"
          ) AS best_day_token
        FROM (
          SELECT x.*,
            -- Larger total in the hour first: see the rule above.
            ROW_NUMBER() OVER (
              PARTITION BY x."type", x.hour, x.day_writer
              ORDER BY x.total DESC, x.token COLLATE "C"
            ) AS hour_rn
          FROM (
            SELECT w.*,
              BOOL_OR(w.has_day_row)
                OVER (PARTITION BY w."type", w.day, w.token) AS day_writer,
              BOOL_OR(w.has_day_row)
                OVER (PARTITION BY w."type", w.day) AS day_contest,
              SUM(w.total)
                OVER (PARTITION BY w."type", w.day, w.token) AS day_total
            FROM (
              SELECT ${a}."type", ${hour} AS hour,
                -- The local day: a day total's named date, else the
                -- reading's own zone or the account's.
                COALESCE(
                  substring(${a}."external_id" from ${Prisma.raw(DAY_TOTAL_DATE_SQL)}),
                  -- readingWallSql's wall clock, with the account zone read
                  -- from the row's user instead of a bound value.
                  to_char(
                    timezone(
                      COALESCE(${a}."time_zone", u."timezone"),
                      timezone('UTC', ${a}."measured_at")
                    ),
                    'YYYY-MM-DD'
                  )
                ) AS day,
                ${a}."ingest_token_id" AS token,
                SUM(${a}."value") AS total,
                BOOL_OR(COALESCE(${a}."external_id" ~ ${Prisma.raw(DAY_TOTAL_ID_SQL)}, false)) AS has_day_row
              FROM measurements ${a}
              JOIN bounds b ON b."user_id" = ${a}."user_id"
              JOIN users u ON u."id" = ${a}."user_id"
              WHERE ${a}."measured_at" >= b.lo
                AND ${a}."measured_at" <= b.hi
                AND ${a}."deleted_at" IS NULL
                AND ${a}."source" = 'EXTERNAL'::"measurement_source"
                AND ${a}."ingest_token_id" IS NOT NULL
                AND ${a}."type" IN (${types})
              GROUP BY 1, 2, 3, 4
            ) w
          ) x
        ) y
      ) z
      WHERE CASE
        WHEN NOT z.day_contest THEN z.hour_rn > 1
        -- The hourly writers together beat every day total: they keep their
        -- hours, the day totals go.
        WHEN COALESCE(z.hourly_day, 0) > z.best_day_total
          THEN z.day_writer OR z.hour_rn > 1
        -- A day total wins: only its token keeps the day.
        ELSE z.token <> z.best_day_token
      END
    ))`;
}

/**
 * `oneExternalWriterPerHourSql` for the readers that build their statement
 * as text with positional parameters: `scope` is SQL text (closed values and
 * `$n` placeholders only), and so is the result.
 */
export function oneExternalWriterPerHourText(opts: {
  alias: string;
  scope: string;
  types?: readonly MeasurementType[] | null;
}): string {
  const sql = oneExternalWriterPerHourSql({
    alias: opts.alias,
    scope: Prisma.raw(opts.scope),
    types: opts.types,
  });
  if (sql.values.length > 0) {
    throw new Error("oneExternalWriterPerHourText: unexpected bound value");
  }
  return sql.text;
}

// ─── the UTC days a write reaches ────────────────────────────

/*
 * The UTC days a write of a summed type can change in the DAY rollup tier.
 *
 * Two `EXTERNAL` writers of a summed type compete per local day
 * (`oneExternalWriterPerHourSql`), and a local day outside UTC spans two UTC
 * days. A write on one of them can flip which writer keeps the day, and the
 * readings that flip with it sit on the other UTC day, whose DAY bucket would
 * otherwise keep them until the nightly audit.
 */

const COMPETING_DAY_MS = 24 * 60 * 60 * 1000;

/** Whether readings of `type` are decided per local day, across UTC days. */
export function competesPerLocalDay(type: MeasurementType): boolean {
  return CUMULATIVE_HK_TYPES.has(type);
}

/**
 * The rows a refold must cover for a write: each row, and for a summed type
 * the instants a day before and after it. A local day containing the written
 * instant lies within a day of it on either side, so the two neighbours
 * cover every UTC day it touches, in any whole-hour zone and on a 23- or
 * 25-hour day.
 */
export function withCompetingDays(
  rows: Array<{ type: MeasurementType; measuredAt: Date }>,
): Array<{ type: MeasurementType; measuredAt: Date }> {
  const out: Array<{ type: MeasurementType; measuredAt: Date }> = [];
  for (const row of rows) {
    out.push(row);
    if (!competesPerLocalDay(row.type)) continue;
    const at = row.measuredAt.getTime();
    out.push({ type: row.type, measuredAt: new Date(at - COMPETING_DAY_MS) });
    out.push({ type: row.type, measuredAt: new Date(at + COMPETING_DAY_MS) });
  }
  return out;
}
