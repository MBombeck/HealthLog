/**
 * Unit pins for the source-rank SQL builders.
 *
 * `canonicalMeasurementsCte` (v1.18.11 perf#3a) was extracted so a statement
 * that references the canonical-source set more than once can bind it as a
 * single `WITH cm AS (…)` CTE and fold away the duplicate DISTINCT-ON
 * self-join. These tests pin:
 *   1. the alias-wrapped `canonicalMeasurementsFrom` is exactly the CTE body
 *      wrapped in `( … ) m` — so the single-reference call site is unchanged;
 *   2. the canonical body reads `measurements` once and picks with one window
 *      function, with no join for the planner to run as a nested loop — so a
 *      fold that references the CTE twice runs the pick once, and a table
 *      without statistics cannot turn it quadratic;
 *   3. the interval whitelist still rejects an unsafe splice;
 *   4. the window counts from an instant the caller took, never from the
 *      database clock.
 */
import { describe, expect, it } from "vitest";

import type { MeasurementType } from "@/generated/prisma/client";

import { boundInstantSql, instantLiteralSql } from "../request-clock-sql";
import {
  RANKED_TYPES,
  buildSourceRankCase,
  canonicalMeasurementsCte,
  canonicalMeasurementsFrom,
  isSourceRankedType,
  sourceLadderOfType,
  sourceRankOfTypeSql,
  canonicalSourceOrderSql,
} from "../source-rank-sql";
import {
  getSourceLadder,
  parseSourcePriority,
} from "@/lib/validations/source-priority";

const RANK = "90";
const NINETY_DAYS = { from: boundInstantSql(2), interval: "90 days" };

describe("canonicalMeasurementsCte / canonicalMeasurementsFrom", () => {
  it("wraps the CTE body verbatim in the ( … ) m alias", () => {
    const cte = canonicalMeasurementsCte(RANK, NINETY_DAYS);
    const from = canonicalMeasurementsFrom(RANK, NINETY_DAYS);
    // The alias form is the CTE body plus the closing `) m` wrapper. Pinning
    // equality means the single-reference call sites keep byte-stable SQL
    // while the CTE body can be reused for the folded double-reference case.
    expect(from).toBe(`(${cte}\n      ) m`);
  });

  it("picks with one window over one scan, with no join", () => {
    // A one-metric read of a type that is not a day sum carries no
    // one-token pick (#1940), so the body is exactly one scan.
    const typed = canonicalMeasurementsCte(RANK, NINETY_DAYS, "PULSE");
    expect(typed.match(/FROM measurements\b/g) ?? []).toHaveLength(1);
    // Every other read adds the pick: an uncorrelated NOT IN over the
    // window's EXTERNAL day-sum rows, a second scan but never a join.
    const cte = canonicalMeasurementsCte(RANK, NINETY_DAYS);
    // The pick reads twice: the scope's span, then the whole local days
    // around it.
    expect(cte.match(/FROM measurements\b/g) ?? []).toHaveLength(3);
    expect(cte).toContain(`'EXTERNAL'::"measurement_source"`);
    // One FIRST_VALUE for the source pick, one for the day-total winner of
    // the token pick.
    expect(cte.match(/FIRST_VALUE\(/g) ?? []).toHaveLength(2);
    expect(typed.match(/FIRST_VALUE\(/g) ?? []).toHaveLength(1);
    expect(typed).not.toMatch(/\bJOIN\b|DISTINCT ON/);
    expect(cte).not.toMatch(/DISTINCT ON/);
    // The only joins are the pick's one-row lookups: the scope's bounds per
    // user and the user's zone, never a join against the readings.
    expect(cte.match(/\bJOIN\s+\w+/g)).toEqual(["JOIN bounds", "JOIN users"]);
  });

  it("binds the user id as $1 and scopes the scan to the window", () => {
    const cte = canonicalMeasurementsCte(RANK, NINETY_DAYS);
    // user id is always a bound parameter, never spliced.
    expect(cte).toContain('"user_id" = $1');
    // The trailing-window bound scopes the one scan, so the pick and the rows
    // it keeps are cut by the same window.
    const intervalMatches =
      cte.match(/>= \$2::timestamp - INTERVAL '90 days'/g) ?? [];
    // Once for the scan, once for the one-token pick's scope (#1940).
    expect(intervalMatches).toHaveLength(2);
  });

  it("never cuts its window on the database clock", () => {
    for (const cte of [
      canonicalMeasurementsCte(RANK, NINETY_DAYS),
      canonicalMeasurementsCte(RANK, { from: boundInstantSql(3) }),
      canonicalMeasurementsCte(RANK, {
        from: instantLiteralSql(new Date("2026-03-01T06:30:00.000Z")),
        interval: "1 day",
      }),
    ]) {
      expect(cte).not.toMatch(/NOW\(\)|CURRENT_|LOCALTIMESTAMP/i);
    }
    expect(
      canonicalMeasurementsCte(RANK, {
        from: instantLiteralSql(new Date("2026-03-01T06:30:00.000Z")),
        interval: "1 day",
      }),
    ).toContain(`>= '2026-03-01 06:30:00.000'::timestamp - INTERVAL '1 day'`);
  });

  it("omits the window clause entirely when no interval is given", () => {
    const cte = canonicalMeasurementsCte(RANK);
    expect(cte).not.toContain("INTERVAL");
  });

  it("reads the whole record when neither a window nor a type is given", () => {
    expect(canonicalMeasurementsCte(RANK)).toMatch(
      /WHERE mm\."user_id" = \$1\s+AND mm\."deleted_at" IS NULL\s+AND \(mm\."source" <> 'EXTERNAL'/,
    );
  });

  it("scopes the scan to the one type a series reads", () => {
    expect(canonicalMeasurementsCte(RANK, undefined, "PULSE")).toMatch(
      /AND mm\."deleted_at" IS NULL\s+AND mm\."type" = 'PULSE'::"measurement_type"\s+AND TRUE\s+\) w/,
    );
  });

  it("rejects a type that is not a plain enum name", () => {
    for (const type of ["PULSE' OR '1'='1", "x' OR mm.\"type\" = 'PULSE"]) {
      expect(() =>
        canonicalMeasurementsCte(RANK, undefined, type as MeasurementType),
      ).toThrow(`unsafe enum literal for SQL splice: ${type}`);
    }
  });

  it("rejects an unsafe interval splice", () => {
    for (const interval of ["90 days; DROP TABLE", "1 day' OR '90 days"]) {
      expect(() =>
        canonicalMeasurementsCte(RANK, { from: boundInstantSql(2), interval }),
      ).toThrow(/unsafe interval/);
    }
  });

  it("rejects an instant that is neither a bound parameter nor a literal it wrote", () => {
    for (const from of [
      "NOW()",
      "$2",
      "'2026-03-01'::timestamp",
      "$2::timestamp; DROP TABLE",
    ]) {
      expect(() =>
        canonicalMeasurementsCte(RANK, { from, interval: "90 days" }),
      ).toThrow(/unsafe instant/);
    }
  });
});

/** Every type a day read picks a source for, pinned so none drops out. */
const LADDER_TYPES = [
  "RESTING_HEART_RATE",
  "HEART_RATE_VARIABILITY",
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
  "STRESS_SCORE",
  "BODY_BATTERY",
  "STRESS_LEVEL",
  "TRAINING_READINESS",
  "ACUTE_TRAINING_LOAD",
  "SLEEP_DURATION",
  "ACTIVITY_STEPS",
  "ACTIVE_ENERGY_BURNED",
  // Resting energy rides the active-energy ladder.
  "BASAL_ENERGY_BURNED",
  "WALKING_RUNNING_DISTANCE",
  "FLIGHTS_CLIMBED",
  // One night typed in, sent by a script and read from a file.
  "PAP_USAGE",
  "PAP_AHI",
  "PAP_LEAK",
  "PAP_PRESSURE",
] as const;

const DEFAULT_PULSE = getSourceLadder(parseSourcePriority(null), "pulse");
const MANUAL_FIRST = { pulse: ["MANUAL", "WITHINGS"] };

describe("the ranked types", () => {
  it("are exactly the types with a source ladder", () => {
    expect([...RANKED_TYPES].sort()).toEqual([...LADDER_TYPES].sort());
    for (const type of LADDER_TYPES) {
      expect(isSourceRankedType(type), type).toBe(true);
    }
    expect(isSourceRankedType("BLOOD_GLUCOSE")).toBe(false);
  });
});

describe("sourceLadderOfType", () => {
  it("reads the default ladder when no priority is saved", () => {
    expect(sourceLadderOfType("PULSE", null)).toEqual(DEFAULT_PULSE);
    expect(DEFAULT_PULSE.length).toBeGreaterThan(1);
  });

  it("reads the person's own ladder", () => {
    const ladder = sourceLadderOfType("PULSE", MANUAL_FIRST);
    expect(ladder.slice(0, 2)).toEqual(["MANUAL", "WITHINGS"]);
    expect(ladder).not.toEqual(DEFAULT_PULSE);
  });

  it("is empty for a type without a ladder", () => {
    expect(sourceLadderOfType("BLOOD_GLUCOSE", null)).toEqual([]);
  });
});

describe("sourceRankOfTypeSql", () => {
  it("ranks the column by the ladder, best source first, off-ladder last", () => {
    const whens = DEFAULT_PULSE.map((s, i) => `WHEN '${s}' THEN ${i}`).join(
      " ",
    );
    expect(sourceRankOfTypeSql("PULSE", null, "m.source")).toBe(
      `CASE m.source::text ${whens} ELSE 90 END`,
    );
  });

  it("follows the person's own ladder", () => {
    expect(sourceRankOfTypeSql("PULSE", MANUAL_FIRST, "src")).toMatch(
      /^CASE src::text WHEN 'MANUAL' THEN 0 WHEN 'WITHINGS' THEN 1 /,
    );
  });

  it("is null for a type without a ladder", () => {
    expect(sourceRankOfTypeSql("BLOOD_GLUCOSE", null, "src")).toBeNull();
  });
});

describe("buildSourceRankCase", () => {
  it("carries one branch per ranked type, each ranking by that type's ladder", () => {
    const sql = buildSourceRankCase(null, "t", "s");
    expect(sql.startsWith("CASE WHEN t = '")).toBe(true);
    expect(sql.endsWith(" ELSE 90 END")).toBe(true);
    for (const type of LADDER_TYPES) {
      const ladder = sourceLadderOfType(type, null);
      const whens = ladder.map((s, i) => `WHEN '${s}' THEN ${i}`).join(" ");
      expect(sql, type).toContain(
        `WHEN t = '${type}' THEN (CASE s ${whens} ELSE 90 END)`,
      );
    }
    expect(sql).not.toContain("BLOOD_GLUCOSE");
    // The branches are separate WHENs, not run together.
    expect(sql.match(/ WHEN t = '/g)).toHaveLength(LADDER_TYPES.length);
  });

  it("follows the person's own ladder", () => {
    expect(buildSourceRankCase(MANUAL_FIRST, "t", "s")).toContain(
      "WHEN t = 'PULSE' THEN (CASE s WHEN 'MANUAL' THEN 0 WHEN 'WITHINGS' THEN 1 ",
    );
  });
});

describe("canonicalSourceOrderSql", () => {
  it("puts an empty day of a summed type behind the ladder", () => {
    const order = canonicalSourceOrderSql({
      rank: "R",
      alias: "p",
      value: "p.total",
    });
    expect(order).toMatch(
      /^\(CASE WHEN p\."type" IN \((?:'[A-Z0-9_]+'::"measurement_type",?)+\) AND p\.total = 0 THEN 1 ELSE 0 END\), \(R\), p\."source"::text$/,
    );
    expect(order).toContain("'ACTIVITY_STEPS'");
    expect(order).not.toContain("'WEIGHT'");
  });

  it("leaves the check on the type out when the rows are of one type", () => {
    const value = '"value"';
    expect(
      canonicalSourceOrderSql({ rank: "R", value, onlyType: "ACTIVITY_STEPS" }),
    ).toBe('(CASE WHEN "value" = 0 THEN 1 ELSE 0 END), (R), "source"::text');
    expect(
      canonicalSourceOrderSql({ rank: "R", value, onlyType: "WEIGHT" }),
    ).toBe('(R), "source"::text');
  });

  it("builds the ladder itself from the person's priority", () => {
    const rank = buildSourceRankCase(MANUAL_FIRST, 'r."type"', 'r."source"');
    const rows = { alias: "r", value: 'r."mean"' };
    expect(
      canonicalSourceOrderSql({ priorityJson: MANUAL_FIRST, ...rows }),
    ).toBe(canonicalSourceOrderSql({ rank, ...rows }));
  });

  it("refuses an alias that is no alias", () => {
    expect(() =>
      canonicalSourceOrderSql({ rank: "R", alias: "p; --", value: "1" }),
    ).toThrow("invalid alias");
  });
});
