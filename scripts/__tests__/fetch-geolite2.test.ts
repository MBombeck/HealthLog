/**
 * scripts/fetch-geolite2.sh with GEO_DB_PROVIDER=ip2location, served from a
 * local mirror of the real IP2Location LITE archives. Runs only when
 * IP2LOCATION_LITE_TEST_DIR holds the downloaded .ZIP and .ZIP.md5 files.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = join(process.cwd(), "scripts/fetch-geolite2.sh");
const SRC = process.env.IP2LOCATION_LITE_TEST_DIR;
const ARCHIVES: Array<[string, string]> = [
  ["db11", "IP2LOCATION-LITE-DB11.MMDB.ZIP"],
  ["asn", "IP2LOCATION-LITE-ASN.MMDB.ZIP"],
];
const haveArchives =
  !!SRC &&
  ARCHIVES.every(
    ([, zip]) =>
      existsSync(join(SRC, zip)) && existsSync(join(SRC, zip + ".md5")),
  );

const work = mkdtempSync(join(tmpdir(), "hl-fetch-geolite2-"));

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

function mirror(name: string, corruptDb11Md5 = false): string {
  const root = join(work, name);
  for (const [folder, zip] of ARCHIVES) {
    mkdirSync(join(root, folder), { recursive: true });
    copyFileSync(join(SRC!, zip), join(root, folder, zip));
    copyFileSync(join(SRC!, zip + ".md5"), join(root, folder, zip + ".md5"));
  }
  if (corruptDb11Md5) {
    writeFileSync(
      join(root, "db11", "IP2LOCATION-LITE-DB11.MMDB.ZIP.md5"),
      "00000000000000000000000000000000  IP2LOCATION-LITE-DB11.MMDB.ZIP\n",
    );
  }
  return "file://" + root;
}

function run(env: Record<string, string>) {
  return spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    env: { ...process.env, MAXMIND_LICENSE_KEY: "", ...env },
  });
}

function md5(file: string): string {
  return createHash("md5").update(readFileSync(file)).digest("hex");
}

describe("fetch-geolite2.sh without GEO_DB_PROVIDER", () => {
  it("still writes the .empty marker when no MaxMind key is set", () => {
    const out = join(work, "default");
    const res = run({ GEOLITE2_OUT_DIR: out });
    expect(res.status).toBe(0);
    expect(existsSync(join(out, ".empty"))).toBe(true);
  });

  it("refuses an unknown provider", () => {
    const res = run({
      GEOLITE2_OUT_DIR: join(work, "unknown"),
      GEO_DB_PROVIDER: "somewhere",
    });
    expect(res.status).toBe(1);
    expect(res.stderr).toContain("unknown GEO_DB_PROVIDER");
  });
});

describe.skipIf(!haveArchives)(
  "fetch-geolite2.sh with GEO_DB_PROVIDER=ip2location",
  () => {
    it("downloads, checks and unpacks the DB11 and ASN LITE MMDBs without a key", () => {
      const out = join(work, "lite");
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, ".empty"), "");
      const res = run({
        GEOLITE2_OUT_DIR: out,
        GEO_DB_PROVIDER: "ip2location",
        IP2LOCATION_LITE_BASE_URL: mirror("good"),
      });
      expect(res.stderr).toContain("done.");
      expect(res.status).toBe(0);
      expect(existsSync(join(out, ".empty"))).toBe(false);
      for (const name of [
        "IP2LOCATION-LITE-DB11.MMDB",
        "IP2LOCATION-LITE-ASN.MMDB",
      ]) {
        expect(existsSync(join(out, name))).toBe(true);
        expect(md5(join(out, name))).toBe(md5(join(SRC!, name)));
      }
    });

    it("aborts on an MD5 mismatch and leaves no database behind", () => {
      const out = join(work, "bad-md5");
      const res = run({
        GEOLITE2_OUT_DIR: out,
        GEO_DB_PROVIDER: "ip2location",
        IP2LOCATION_LITE_BASE_URL: mirror("bad", true),
      });
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("MD5 mismatch");
      expect(existsSync(join(out, "IP2LOCATION-LITE-DB11.MMDB"))).toBe(false);
    });

    it("aborts when the download fails", () => {
      const out = join(work, "missing");
      const res = run({
        GEOLITE2_OUT_DIR: out,
        GEO_DB_PROVIDER: "ip2location",
        IP2LOCATION_LITE_BASE_URL: "file://" + join(work, "nowhere"),
      });
      expect(res.status).toBe(1);
      expect(res.stderr).toContain("download failed");
    });
  },
);
