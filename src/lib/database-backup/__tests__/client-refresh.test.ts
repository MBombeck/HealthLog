/**
 * The boot check that writes a dump the server can take back (#1431): a
 * Postgres 16 server whose newest dump was written by `pg_dump` 19 (1.49.0 to
 * 1.50.x) gets the nightly job sent at once, and only then.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/jobs/boss-instance", () => ({ getGlobalBoss: () => null }));

import {
  CLIENT_REFRESH_SINGLETON_KEY,
  enqueueDumpWithFittingClient,
  freshDumpDue,
} from "../client-refresh";
import { DATABASE_BACKUP_QUEUE } from "@/lib/jobs/database-backup-queue";

const CLIENTS = [
  { path: "pg_dump", versionLine: "pg_dump (PostgreSQL) 19.1" },
  {
    path: "/usr/lib/postgresql/16/bin/pg_dump",
    versionLine: "pg_dump (PostgreSQL) 16.6",
  },
];

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

/** A dump directory with one good dump per entry, newest last. */
function dumpDir(dumps: Array<{ stamp: string; pgDump: string | null }>) {
  const dir = mkdtempSync(join(tmpdir(), "hl-client-refresh-"));
  dirs.push(dir);
  for (const { stamp, pgDump } of dumps) {
    const base = `healthlog-${stamp}-daily`;
    writeFileSync(join(dir, `${base}.dump`), "x");
    writeFileSync(
      join(dir, `${base}.manifest.json`),
      JSON.stringify({
        format: "healthlog-database-dump",
        formatVersion: 1,
        kind: "daily",
        file: `${base}.dump`,
        postgres: { serverVersion: "16.6", serverVersionNum: 160006, pgDump },
        dump: { bytes: 1, sha256: "0", entries: 1 },
        rowCounts: {},
        keys: { encryption: {} },
      }),
    );
  }
  return dir;
}

function run(
  dir: string,
  serverVersionNum: number | null,
  extra: { env?: Record<string, string>; persistent?: boolean } = {},
) {
  const send = vi.fn(async () => "job-1");
  const result = enqueueDumpWithFittingClient({
    env: { DB_BACKUP_DIR: dir, ...extra.env },
    persistent: () => extra.persistent ?? true,
    serverVersionNum: async () => serverVersionNum,
    clients: async () => CLIENTS,
    send,
  });
  return { result, send };
}

describe("freshDumpDue", () => {
  it("is due when the picked client is older than the dump's and fits the server", () => {
    expect(
      freshDumpDue({
        newestDumpClientMajor: 19,
        serverMajor: 16,
        pickedClientMajor: 16,
      }),
    ).toBe(true);
  });

  it.each([
    [16, 16, 16, "the dump already has the fitting client"],
    [19, 17, 19, "17 has no client of its own; 19 is right"],
    [19, 19, 19, "same major"],
    [19, 16, 19, "the image has no 16 client"],
    [null, 16, 16, "the dump's client is unknown"],
    [19, null, 16, "the server is unknown"],
    [19, 16, null, "the picked client is unknown"],
  ])("%s / %s / %s is not due: %s", (dump, server, picked, _why) => {
    expect(
      freshDumpDue({
        newestDumpClientMajor: dump as number | null,
        serverMajor: server as number | null,
        pickedClientMajor: picked as number | null,
      }),
    ).toBe(false);
  });
});

describe("enqueueDumpWithFittingClient", () => {
  it("sends the nightly job once when the newest dump came from pg_dump 19 on a 16 server", async () => {
    const dir = dumpDir([
      { stamp: "20261201T013000Z", pgDump: "pg_dump (PostgreSQL) 19.1" },
    ]);
    const { result, send } = run(dir, 160006);
    expect(await result).toEqual({
      enqueued: true,
      reason: "client_newer_than_server",
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(
      DATABASE_BACKUP_QUEUE,
      {},
      expect.objectContaining({
        singletonKey: CLIENT_REFRESH_SINGLETON_KEY,
        // A key alone deduplicates nothing on a `standard` queue.
        singletonSeconds: 3600,
      }),
    );
  });

  it("sends nothing once the newest dump was written by the 16 client", async () => {
    const dir = dumpDir([
      { stamp: "20261201T013000Z", pgDump: "pg_dump (PostgreSQL) 19.1" },
      { stamp: "20261212T013000Z", pgDump: "pg_dump (PostgreSQL) 16.6" },
    ]);
    const { result, send } = run(dir, 160006);
    expect((await result).enqueued).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("sends nothing for a server on 17 or newer", async () => {
    const dir = dumpDir([
      { stamp: "20261201T013000Z", pgDump: "pg_dump (PostgreSQL) 19.1" },
    ]);
    for (const num of [170004, 180001, 190001]) {
      const { result, send } = run(dir, num);
      expect((await result).enqueued).toBe(false);
      expect(send).not.toHaveBeenCalled();
    }
  });

  it("sends nothing without a kept directory, a dump, or with dumps off", async () => {
    const dir = dumpDir([
      { stamp: "20261201T013000Z", pgDump: "pg_dump (PostgreSQL) 19.1" },
    ]);
    const empty = dumpDir([]);
    for (const { result, send } of [
      run(dir, 160006, { persistent: false }),
      run(empty, 160006),
      run(dir, 160006, { env: { DB_BACKUP_ENABLED: "false" } }),
    ]) {
      expect((await result).enqueued).toBe(false);
      expect(send).not.toHaveBeenCalled();
    }
  });
});
