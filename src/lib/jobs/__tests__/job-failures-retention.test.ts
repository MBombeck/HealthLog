import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  FAILED_ROW_AVAILABILITY_FLOOR_HOURS,
  JOB_FAILURE_WINDOW_HOURS,
  PG_BOSS_DEFAULT_FAILED_ROW_AVAILABILITY_HOURS,
  failureReaderRetention,
} from "@/lib/jobs/job-failures";

const PG_BOSS_ROOT = join(process.cwd(), "node_modules/pg-boss");

describe("pg-boss failed-row ledger retention", () => {
  it("pins the installed source assumptions behind the 72-hour reader", () => {
    const packageJson = JSON.parse(
      readFileSync(join(PG_BOSS_ROOT, "package.json"), "utf8"),
    ) as { version: string };
    const plans = readFileSync(join(PG_BOSS_ROOT, "dist/plans.js"), "utf8");

    expect(packageJson.version).toBe("12.43.0");
    expect(plans).toContain("retention_seconds: FORTEEN_DAYS");
    expect(plans).toContain("deletion_seconds: SEVEN_DAYS");
    // Since 12.37 the clock is read through job_now(), which is
    // pg_catalog.now() unless a test clock opts in, so the seven-day deletion
    // is unchanged. 12.39 and 12.40 changed schedules, queue pausing and
    // warnings; 12.40.1 escapes inlined SQL literals and moves a redriven flow
    // parent's dependencies. 12.41.0 runs only BAM commands its own migrations
    // queued and retries a failed LISTEN; the schema stays at 48. 12.42 moves
    // it to 49 with one index for grouped fetches and keeps a completed flow
    // parent until its dependents are released; 12.43 lets a failed scheduler
    // start be retried. The failed-row retention and deletion are as they were.
    expect(plans).toContain(
      "completed_on + deletion_seconds * interval '1s' < ${schema}.job_now()",
    );
    expect(plans).toContain("CLOCK_FUNCTION_BODY = 'SELECT pg_catalog.now();'");
    expect(JOB_FAILURE_WINDOW_HOURS).toBeLessThan(
      PG_BOSS_DEFAULT_FAILED_ROW_AVAILABILITY_HOURS,
    );
  });

  it("keeps the per-queue floor above the reader window, with a day of slack", () => {
    expect(JOB_FAILURE_WINDOW_HOURS).toBe(72);
    expect(FAILED_ROW_AVAILABILITY_FLOOR_HOURS).toBe(96);
    expect(FAILED_ROW_AVAILABILITY_FLOOR_HOURS).toBeLessThanOrEqual(
      PG_BOSS_DEFAULT_FAILED_ROW_AVAILABILITY_HOURS,
    );
  });

  it("refuses a queue retention that would hide failures from the readers", () => {
    expect(failureReaderRetention(96)).toEqual({ deleteAfterSeconds: 345_600 });
    expect(failureReaderRetention(7 * 24)).toEqual({
      deleteAfterSeconds: 604_800,
    });
    expect(() => failureReaderRetention(95)).toThrow(RangeError);
    expect(() => failureReaderRetention(24)).toThrow(RangeError);
    expect(() => failureReaderRetention(Number.NaN)).toThrow(RangeError);
  });

  it("pins the queue defaults the data-backup window had to escape", () => {
    const plans = readFileSync(join(PG_BOSS_ROOT, "dist/plans.js"), "utf8");

    // These two lines are the whole story behind the weekly backup's "job
    // timed out": a pass with no send options gets fifteen minutes and two
    // redeliveries, so a snapshot that cannot finish in fifteen minutes gives
    // up 45 minutes later having never once completed. If a pg-boss upgrade
    // changes either default, `DATA_BACKUP_SEND_OPTIONS` deserves a re-read.
    expect(plans).toContain("expire_seconds: FIFTEEN_MINUTES");
    expect(plans).toContain("retry_limit: 2");
  });
});
