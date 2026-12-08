/**
 * The dump and the restore against every PostgreSQL major an install may run
 * its own database on, with the client tools the image ships (#1431).
 *
 * The image carries `pg_dump` / `pg_restore` of the newest supported major on
 * PATH and the 16 client in a directory `PG_CLIENT_BIN_DIRS` names. A newer
 * `pg_restore` reads a 16 server's dump but opens its session with
 * `SET transaction_timeout`, which 16 does not know, so in one transaction
 * with `--exit-on-error` the restore failed as a whole. Each case here starts
 * a server of one major, migrates it as a boot does, takes the dump through
 * the same core as the nightly dump and the dump before migrating, and
 * restores it with `db-restore` into an empty database on the same server.
 *
 * The client images are the two the Dockerfile pins, read from it, so the
 * test runs the binaries the image ships. Each runs in its own container on
 * a network shared with the server; small forwarders on this machine stand in
 * for the binaries and run them there with `docker exec`.
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import {
  GenericContainer,
  Network,
  type StartedNetwork,
  type StartedTestContainer,
} from "testcontainers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  clientMajorFromVersionLine,
  connect,
  countRows,
  createDatabaseDump,
} from "@/lib/database-backup/dump-core.mjs";

import { main as restoreMain } from "../../scripts/db-restore.mjs";

const ROOT = process.cwd();
const DOCKERFILE = readFileSync(join(ROOT, "Dockerfile"), "utf8");

/** The base image of a Dockerfile stage. */
function stageImage(stage: string): string {
  const match = new RegExp(`^FROM (\\S+) AS ${stage}$`, "m").exec(DOCKERFILE);
  if (!match) throw new Error(`the Dockerfile has no ${stage} stage`);
  return match[1]!;
}

const work = mkdtempSync(join(tmpdir(), "hl-pg-majors-"));
const newestBin = join(work, "newest", "bin");
const oldBin = join(work, "16", "bin");
const originalPath = process.env.PATH;
const originalDirs = process.env.PG_CLIENT_BIN_DIRS;

let network: StartedNetwork;
const clients: StartedTestContainer[] = [];

/**
 * `pg_dump` / `pg_restore` forwarders into `container`. The server they talk
 * to is the network alias in HL_TEST_PGHOST, on its own port; user, password
 * and database come from the PG* variables the dump core sets. A `--file`
 * names a path on this machine, so the forwarder takes it off the command and
 * writes the tool's output there; a file argument that exists here is fed on
 * standard input, which both tools read when no file is named.
 */
function writeForwarders(dir: string, container: string): void {
  mkdirSync(dir, { recursive: true });
  for (const tool of ["pg_dump", "pg_restore"]) {
    const path = join(dir, tool);
    writeFileSync(
      path,
      `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { createReadStream, createWriteStream, existsSync } = require("node:fs");
const args = process.argv.slice(2);
let output = null;
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith("--file=")) {
    output = args[i].slice("--file=".length);
    args.splice(i--, 1);
  }
}
let input = null;
if (args.length && !args[args.length - 1].startsWith("-") && existsSync(args[args.length - 1])) {
  input = args.pop();
}
const env = ["-e", "PGHOST=" + (process.env.HL_TEST_PGHOST || "127.0.0.1"), "-e", "PGPORT=5432"];
for (const name of ["PGUSER", "PGPASSWORD", "PGDATABASE"]) {
  if (process.env[name] !== undefined) env.push("-e", name + "=" + process.env[name]);
}
const child = spawn("docker", ["exec", ...(input ? ["-i"] : []), ...env, ${JSON.stringify(container)}, ${JSON.stringify(tool)}, ...args], {
  stdio: [input ? "pipe" : "ignore", "pipe", "inherit"],
});
child.on("error", (err) => {
  process.stderr.write("forwarder: " + err.message + "\\n");
  process.exit(127);
});
if (input) {
  child.stdin.on("error", (err) => process.stderr.write("forwarder stdin: " + err.code + "\\n"));
  createReadStream(input).pipe(child.stdin);
}
const sink = output ? createWriteStream(output, { flags: "w" }) : process.stdout;
child.stdout.pipe(sink);
const sinkDone = output
  ? new Promise((resolve, reject) => {
      sink.once("finish", resolve);
      sink.once("error", reject);
    })
  : new Promise((resolve) => child.stdout.once("end", resolve));
child.on("close", (code, signal) => {
  sinkDone.then(
    () => { process.exitCode = code ?? (signal ? 1 : 0); },
    (err) => {
      process.stderr.write("forwarder output: " + err.message + "\\n");
      process.exitCode = 1;
    },
  );
});
`,
    );
    chmodSync(path, 0o755);
  }
}

/** A client image kept running so its binaries can be exec'd. */
async function startClient(image: string): Promise<string> {
  const started = await new GenericContainer(image)
    .withNetwork(network)
    .withEntrypoint(["sleep"])
    .withCommand(["infinity"])
    .start();
  clients.push(started);
  return started.getId();
}

beforeAll(async () => {
  network = await new Network().start();
  const [newest, old] = await Promise.all([
    startClient(stageImage("pgclient")),
    startClient(stageImage("pgclient16")),
  ]);
  writeForwarders(newestBin, newest);
  writeForwarders(oldBin, old);
  // As in the image: the newest client on PATH, the 16 client named beside it.
  process.env.PATH = `${newestBin}:${originalPath}`;
  process.env.PG_CLIENT_BIN_DIRS = oldBin;
}, 300_000);

afterAll(async () => {
  process.env.PATH = originalPath;
  if (originalDirs === undefined) delete process.env.PG_CLIENT_BIN_DIRS;
  else process.env.PG_CLIENT_BIN_DIRS = originalDirs;
  vi.unstubAllEnvs();
  await Promise.all(clients.map((c) => c.stop({ remove: true })));
  await network?.stop();
  rmSync(work, { recursive: true, force: true });
}, 120_000);

const newestMajor = Number(
  /^postgres:(\d+)\./.exec(stageImage("pgclient"))![1],
);

describe.each([
  // A 16 server gets the 16 client: the newer pg_restore cannot restore
  // into it. 17 and up are served by the newest client.
  { major: 16, client: 16 },
  { major: 17, client: newestMajor },
  { major: 18, client: newestMajor },
])("an install on its own Postgres $major", ({ major, client }) => {
  const alias = `db${major}`;
  const backups = join(work, `backups-${major}`);
  let server: StartedPostgreSqlContainer;
  let sourceUrl = "";
  let targetUrl = "";

  beforeAll(async () => {
    mkdirSync(backups, { recursive: true });
    server = await new PostgreSqlContainer(`postgres:${major}-alpine`)
      .withNetwork(network)
      .withNetworkAliases(alias)
      .withDatabase("healthlog")
      .withUsername("healthlog")
      .withPassword("healthlog")
      .start();
    sourceUrl = `${server.getConnectionUri()}?schema=public`;
    // The migrations a boot applies, on this major.
    execFileSync(
      join(ROOT, "node_modules", ".bin", "prisma"),
      ["migrate", "deploy"],
      {
        cwd: ROOT,
        stdio: "pipe",
        env: { ...process.env, DATABASE_URL: sourceUrl },
      },
    );
    const admin = await connect(sourceUrl);
    try {
      await admin.query("CREATE DATABASE restored");
    } finally {
      await admin.end();
    }
    const target = new URL(server.getConnectionUri());
    target.pathname = "/restored";
    targetUrl = `${target.toString()}?schema=public`;
    process.env.HL_TEST_PGHOST = alias;
  }, 300_000);

  afterAll(async () => {
    await server?.stop({ remove: true });
  }, 120_000);

  it(`dumps with the ${client} client and restores every row`, async () => {
    process.env.HL_TEST_PGHOST = alias;
    const env = { ...process.env, DB_BACKUP_DIR: backups };
    const { manifest } = await createDatabaseDump({
      databaseUrl: sourceUrl,
      dir: backups,
      kind: "pre-migration",
      env,
    });
    expect(manifest.postgres.serverVersionNum).toBeGreaterThanOrEqual(
      major * 10000,
    );
    expect(manifest.postgres.serverVersionNum).toBeLessThan(
      (major + 1) * 10000,
    );
    expect(clientMajorFromVersionLine(manifest.postgres.pgDump)).toBe(client);

    const lines: string[] = [];
    const log = vi
      .spyOn(console, "log")
      .mockImplementation((l: string) => void lines.push(String(l)));
    const error = vi
      .spyOn(console, "error")
      .mockImplementation((l: string) => void lines.push(String(l)));
    let code: number;
    try {
      code = await restoreMain([manifest.file], {
        ...env,
        DATABASE_URL: targetUrl,
      });
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
    expect(code, lines.join("\n")).toBe(0);

    const restored = await connect(targetUrl);
    try {
      const counts = await countRows(restored);
      expect(counts).toEqual(manifest.rowCounts);
      expect(Object.values(counts).some((n) => n > 0)).toBe(true);
    } finally {
      await restored.end();
    }
  }, 300_000);
});
