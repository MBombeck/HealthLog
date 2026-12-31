/**
 * The restore's refusals, which all come before it writes anything.
 *
 * The database is a stand-in here: `connect` answers a client whose only use
 * is to be asked which tables exist, and `runTool` (which would run
 * `pg_restore`) is a spy that must never be called on a refusal. The real
 * restore into a real empty database, and its refusal of a real database with
 * tables, are in `tests/integration/database-backup.test.ts` and in the
 * compose drill (`scripts/compose-dr-drill.sh`).
 */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tablesInTarget = vi.fn(async (): Promise<string[]> => []);
const runTool = vi.fn(async (..._args: unknown[]) => "");
/** What the target answers for `server_version_num`; null answers nothing. */
let serverVersionNum: number | null = null;
const end = vi.fn(async () => {});
/** What the stand-in bucket lists under `database/`; downloads are refused. */
const bucketKeys = vi.fn(async (): Promise<string[]> => []);
const downloads = vi.fn(async (key: string) => {
  throw new Error(`no download in this test: ${key}`);
});

vi.mock("../../src/lib/database-backup/dump-core.mjs", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  connect: async () => ({
    query: async (sql: string) =>
      serverVersionNum !== null && /server_version_num/.test(sql)
        ? {
            rows: [{ v: `${serverVersionNum / 10000}.0`, n: serverVersionNum }],
          }
        : { rows: [] },
    end,
  }),
  listUserTables: () => tablesInTarget(),
  runTool: (...args: unknown[]) => runTool(...(args as [])),
  installedClients: async (tool: string) => [
    {
      path: tool,
      versionLine:
        String((await runTool(tool, ["--version"])) ?? "").trim() || null,
    },
  ],
  openBucket: async () => ({
    list: () => bucketKeys(),
    download: (key: string) => downloads(key),
  }),
}));

import { buildManifest } from "../../src/lib/database-backup/dump-core.mjs";
import { main, restoredText } from "../db-restore.mjs";

const KEY_A = "a".repeat(64);
const KEY_B = "b".repeat(64);
const BASE = "healthlog-20261025T013000Z-daily";

let dir: string;
let errors: string[];
let lines: string[];

function env(extra: Record<string, string> = {}) {
  return {
    DATABASE_URL: "postgresql://healthlog:pw@db:5432/healthlog?schema=public",
    DB_BACKUP_DIR: dir,
    ENCRYPTION_KEY: KEY_A,
    API_TOKEN_HMAC_KEY: "hmac",
    ...extra,
  };
}

/** A dump file and a manifest that describes it, written with KEY_A. */
function writeDump(body = Buffer.from("PGDMP not really an archive")) {
  writeFileSync(join(dir, `${BASE}.dump`), body);
  const manifest = buildManifest({
    kind: "daily",
    file: `${BASE}.dump`,
    createdAt: new Date("2026-10-25T01:30:00Z"),
    appVersion: "1.46.0",
    buildSha: null,
    latestMigration: "0486_database_backup_runs",
    server: { version: "18.6", versionNum: 180006 },
    pgDump: null,
    archive: {
      bytes: body.length,
      sha256: createHash("sha256").update(body).digest("hex"),
      entries: 1,
    },
    rowCounts: { "public.users": 2 },
    env: { ENCRYPTION_KEY: KEY_A, API_TOKEN_HMAC_KEY: "hmac" },
  });
  writeFileSync(
    join(dir, `${BASE}.manifest.json`),
    JSON.stringify(manifest, null, 2),
  );
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "hl-db-restore-"));
  errors = [];
  lines = [];
  vi.spyOn(console, "error").mockImplementation((line: string) => {
    errors.push(String(line));
  });
  vi.spyOn(console, "log").mockImplementation((line: string) => {
    lines.push(String(line));
  });
  tablesInTarget.mockResolvedValue([]);
  runTool.mockReset();
  runTool.mockResolvedValue("");
  serverVersionNum = null;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("db-restore refuses before it writes", () => {
  it("refuses a target database that already holds tables", async () => {
    writeDump();
    tablesInTarget.mockResolvedValue(["public.users", "public.sessions"]);
    expect(await main(["latest"], env())).toBe(1);
    expect(errors.join("\n")).toMatch(
      /already holds 2 tables .*only into an empty database/,
    );
    expect(runTool).not.toHaveBeenCalled();
  });

  it("refuses when the active encryption key is not the dump's, and names it", async () => {
    writeDump();
    expect(await main(["latest"], env({ ENCRYPTION_KEY: KEY_B }))).toBe(1);
    expect(lines.join("\n")).toMatch(/KEY MISMATCH: ENCRYPTION_KEYS\[v1\]/);
    expect(errors.join("\n")).toMatch(/refusing to restore/);
    expect(runTool).not.toHaveBeenCalled();
  });

  it("goes past the key check with --ignore-key-mismatch, and still refuses a full database", async () => {
    writeDump();
    tablesInTarget.mockResolvedValue(["public.users"]);
    expect(
      await main(
        ["latest", "--ignore-key-mismatch"],
        env({ ENCRYPTION_KEY: KEY_B }),
      ),
    ).toBe(1);
    expect(errors.join("\n")).toMatch(/already holds 1 table /);
    expect(runTool).not.toHaveBeenCalled();
  });

  it("refuses a dump that does not match its manifest", async () => {
    writeDump();
    writeFileSync(join(dir, `${BASE}.dump`), "PGDMP altered");
    expect(await main(["latest"], env())).toBe(1);
    expect(errors.join("\n")).toMatch(/does not match its manifest/);
    expect(runTool).not.toHaveBeenCalled();
  });

  it("refuses a dump without its manifest, and a file it did not write", async () => {
    writeFileSync(join(dir, `${BASE}.dump`), "x");
    expect(await main([`${BASE}.dump`], env())).toBe(1);
    expect(errors.join("\n")).toMatch(/manifest.json is missing/);
    writeFileSync(join(dir, "other.dump"), "x");
    expect(await main(["other.dump"], env())).toBe(1);
    expect(errors.join("\n")).toMatch(/not a HealthLog database dump/);
    expect(runTool).not.toHaveBeenCalled();
  });

  // #1431: the same ceiling as the dump's. `pg_restore` is not run against a
  // server newer than its own major; the refusal names both and the way out.
  it("refuses a server newer than this image's pg_restore, before it restores", async () => {
    writeDump();
    serverVersionNum = 200000;
    runTool.mockImplementation(async (...args: unknown[]) =>
      (args[1] as string[]).includes("--version")
        ? "pg_restore (PostgreSQL) 19.1\n"
        : "",
    );
    expect(await main(["latest"], env())).toBe(1);
    expect(errors.join("\n")).toMatch(
      /This image's PostgreSQL client \(pg_restore\) is 19; your server is 20\./,
    );
    const restored = runTool.mock.calls.filter(
      (c) => !(c[1] as string[]).includes("--version"),
    );
    expect(restored).toEqual([]);
  });

  it("restores into a server of the client's own major", async () => {
    writeDump();
    serverVersionNum = 190001;
    runTool.mockImplementation(async (...args: unknown[]) =>
      (args[1] as string[]).includes("--version")
        ? "pg_restore (PostgreSQL) 19.1\n"
        : "",
    );
    await main(["latest"], env());
    expect(
      runTool.mock.calls.some(
        (c) =>
          c[0] === "pg_restore" &&
          (c[1] as string[]).includes("--single-transaction"),
      ),
    ).toBe(true);
  });

  it("says when there is nothing to restore, and how it is used", async () => {
    expect(await main(["latest"], env())).toBe(1);
    expect(errors.join("\n")).toMatch(/no restorable dump/);
    expect(await main([], env())).toBe(2);
  });

  it("refuses --from-bucket without a configured bucket, before it connects", async () => {
    expect(await main(["latest", "--from-bucket"], env())).toBe(1);
    expect(errors.join("\n")).toMatch(/--from-bucket needs BACKUP_S3_ENDPOINT/);
    expect(runTool).not.toHaveBeenCalled();
  });

  // Two instances may share a bucket. `latest --from-bucket` took the newest
  // dump in it, whichever instance wrote it.
  it("does not take another instance's dump from a shared bucket unless told", async () => {
    const bucketEnv = env({
      APP_URL: "https://health.example.org",
      BACKUP_S3_ENDPOINT: "https://bucket.example",
      BACKUP_S3_BUCKET: "shared",
      BACKUP_S3_ACCESS_KEY: "a",
      BACKUP_S3_SECRET_KEY: "s",
      BACKUP_ENCRYPTION_KEY: KEY_B,
    });
    const other =
      "database/staging.example.org/healthlog-20261025T013000Z-daily";
    bucketKeys.mockResolvedValue([
      `${other}.dump.enc`,
      `${other}.manifest.json.enc`,
    ]);
    expect(await main(["latest", "--from-bucket"], bucketEnv)).toBe(1);
    expect(errors.join("\n")).toMatch(
      /no database dump of this instance \(health\.example\.org\).*holds dumps of: staging\.example\.org.*--instance=/,
    );
    expect(downloads).not.toHaveBeenCalled();

    // Told: the other instance's newest dump is fetched.
    await main(
      ["latest", "--from-bucket", "--instance=staging.example.org"],
      bucketEnv,
    );
    expect(downloads).toHaveBeenCalledWith(`${other}.manifest.json.enc`);
  });

  it("removes a decrypted copy a killed restore left behind before it starts", async () => {
    const { mkdirSync, existsSync } = await import("node:fs");
    mkdirSync(join(dir, ".restore-abc123"));
    writeFileSync(join(dir, ".restore-abc123", `${BASE}.dump`), "PGDMP");
    mkdirSync(join(dir, ".download-def456"));
    writeDump();
    tablesInTarget.mockResolvedValue(["public.users"]);
    await main(["latest"], env());
    expect(existsSync(join(dir, ".restore-abc123"))).toBe(false);
    expect(existsSync(join(dir, ".download-def456"))).toBe(false);
    expect(lines.join("\n")).toMatch(/removed \.restore-abc123/);
  });

  it("lists what is there", async () => {
    writeDump();
    expect(await main(["list"], env())).toBe(0);
    expect(lines.join("\n")).toContain(`${BASE}.dump  daily`);
  });
});

describe("the closing line of a restore", () => {
  const manifest = {
    file: "healthlog-20270102T080000Z-daily.dump",
    kind: "daily",
    appVersion: "1.51.0",
    latestMigration: "0498_medication_note",
  };

  it("names the version that wrote a daily dump", () => {
    expect(restoredText(manifest)).toContain(
      "(HealthLog 1.51.0, newest migration 0498_medication_note)",
    );
  });

  it("does not send someone going back to the version that wrote a pre-migration dump", () => {
    const text = restoredText({
      ...manifest,
      file: "healthlog-20270102T080000Z-pre-migration.dump",
      kind: "pre-migration",
    });
    expect(text).not.toContain("1.51.0");
    expect(text).toContain("the version you ran before that update");
    expect(text).toContain("newest migration 0498_medication_note");
  });
});
