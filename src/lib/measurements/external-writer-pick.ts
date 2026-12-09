/**
 * One writer per day for the summed day totals of `EXTERNAL` (#1940).
 *
 * Every `EXTERNAL` row carries the access token it arrived with
 * (`ingestTokenId`). Two bridges sending the same day's steps through two
 * tokens are two writers of one total, not two halves of it, so a day keeps
 * the readings of one token and drops the others. The source pick (the
 * ladder) runs afterwards and is unchanged: the dropped token shares its
 * source with the kept one.
 *
 * The kept token is the one with the larger total for the day, then the
 * smaller token id, the same tiebreak the sleep writer pick uses once the
 * ladders cannot separate two writers. The pick looks at the day's rows only,
 * so a reader that cuts the day the same way makes the same pick, and the
 * rollup tier (UTC days) and the live reads cut in UTC agree.
 *
 * Out of scope by design: a row without a token (written before tokens were
 * stored, or whose token row was deleted) is always kept, as before; other
 * sources are untouched; types that are not day sums are untouched, because
 * a mean of two writers is a different question.
 */
import { Prisma } from "@/generated/prisma/client";
import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";

import { CUMULATIVE_HK_TYPES } from "./apple-health-mapping";

const ENUM_LITERAL = /^[A-Z0-9_]+$/;
const ALIAS = /^[a-z_]+$/;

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
 * belongs to an `EXTERNAL` token other than its day's kept token.
 *
 * `day` is the day the reader cuts, written against `alias`; `scope` is the
 * row filter the reader applies (user, window, types), also against `alias`.
 * Both are reused inside an uncorrelated subquery that reads `measurements`
 * under the same alias, so the pick sees exactly the rows the reader sees and
 * the subquery runs once. Rows the reader drops for other reasons (a value
 * range, a clock cut) belong in `scope` too, or the pick and the read differ.
 */
export function oneExternalWriterPerDaySql(opts: {
  alias: string;
  day: Prisma.Sql;
  scope: Prisma.Sql;
}): Prisma.Sql {
  if (!ALIAS.test(opts.alias)) throw new Error(`invalid alias: ${opts.alias}`);
  const a = Prisma.raw(opts.alias);
  const types = Prisma.raw(SUMMED_TYPE_LIST);
  return Prisma.sql`(${a}."source" <> 'EXTERNAL'::"measurement_source"
    OR ${a}."ingest_token_id" IS NULL
    OR ${a}."type" NOT IN (${types})
    OR (${a}."type", ${opts.day}, ${a}."ingest_token_id") NOT IN (
      SELECT l."type", l.day, l.token
      FROM (
        SELECT w."type", w.day, w.token,
          ROW_NUMBER() OVER (
            PARTITION BY w."type", w.day
            ORDER BY w.total DESC, w.token COLLATE "C"
          ) AS rn
        FROM (
          SELECT ${a}."type", ${opts.day} AS day,
            ${a}."ingest_token_id" AS token,
            SUM(${a}."value") AS total
          FROM measurements ${a}
          WHERE ${opts.scope}
            AND ${a}."deleted_at" IS NULL
            AND ${a}."source" = 'EXTERNAL'::"measurement_source"
            AND ${a}."ingest_token_id" IS NOT NULL
            AND ${a}."type" IN (${types})
          GROUP BY 1, 2, 3
        ) w
      ) l
      WHERE l.rn > 1
    ))`;
}

/**
 * `oneExternalWriterPerDaySql` for the readers that build their statement as
 * text with positional parameters: `day` and `scope` are SQL text (closed
 * values and `$n` placeholders only), and so is the result.
 */
export function oneExternalWriterPerDayText(opts: {
  alias: string;
  day: string;
  scope: string;
}): string {
  const sql = oneExternalWriterPerDaySql({
    alias: opts.alias,
    day: Prisma.raw(opts.day),
    scope: Prisma.raw(opts.scope),
  });
  if (sql.values.length > 0) {
    throw new Error("oneExternalWriterPerDayText: unexpected bound value");
  }
  return sql.text;
}

/** The fields the in-memory pick reads. */
export interface ExternalWriterRow {
  type: MeasurementType;
  source: MeasurementSource;
  ingestTokenId?: string | null;
  measuredAt: Date;
  value: number;
}

/**
 * The in-memory twin of `oneExternalWriterPerDaySql`, for readers that hold
 * raw rows: drops the readings of every `EXTERNAL` token but the kept one per
 * type and `dayKey` day. Order of the kept rows is preserved.
 */
export function keepOneExternalWriterPerDay<T extends ExternalWriterRow>(
  rows: readonly T[],
  dayKey: (d: Date) => string,
): T[] {
  const totals = new Map<string, Map<string, number>>();
  const slotOf = (r: T): string | null =>
    r.source === "EXTERNAL" &&
    r.ingestTokenId != null &&
    CUMULATIVE_HK_TYPES.has(r.type)
      ? `${r.type}|${dayKey(r.measuredAt)}`
      : null;
  for (const r of rows) {
    const slot = slotOf(r);
    if (slot === null) continue;
    const perToken = totals.get(slot) ?? new Map<string, number>();
    perToken.set(
      r.ingestTokenId!,
      (perToken.get(r.ingestTokenId!) ?? 0) + r.value,
    );
    totals.set(slot, perToken);
  }
  const kept = new Map<string, string>();
  for (const [slot, perToken] of totals) {
    let best: [string, number] | null = null;
    for (const entry of perToken) {
      if (
        best === null ||
        entry[1] > best[1] ||
        (entry[1] === best[1] && entry[0] < best[0])
      ) {
        best = entry;
      }
    }
    if (best) kept.set(slot, best[0]);
  }
  if (kept.size === 0) return [...rows];
  return rows.filter((r) => {
    const slot = slotOf(r);
    return slot === null || kept.get(slot) === r.ingestTokenId;
  });
}
