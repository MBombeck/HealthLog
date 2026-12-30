/**
 * IP2Location LITE as a second offline source next to GeoLite2.
 *
 * Runs against the real IP2Location LITE DB11 and ASN LITE MMDB files when
 * IP2LOCATION_LITE_TEST_DIR points at a directory holding them, and skips
 * otherwise, because the files are large and not committed.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal<typeof import("undici")>();
  return {
    ...actual,
    fetch: (input: unknown, init?: unknown) =>
      (globalThis.fetch as unknown as (i: unknown, n?: unknown) => unknown)(
        input,
        init,
      ),
  };
});

const LITE_DIR = process.env.IP2LOCATION_LITE_TEST_DIR;
const haveLite =
  !!LITE_DIR &&
  fs.existsSync(path.join(LITE_DIR, "IP2LOCATION-LITE-DB11.MMDB")) &&
  fs.existsSync(path.join(LITE_DIR, "IP2LOCATION-LITE-ASN.MMDB"));

const ORIGINAL_ENV = { ...process.env };
let dir: string;

beforeEach(() => {
  process.env = { ...ORIGINAL_ENV };
  delete process.env.IP_GEO_LOOKUP_URL;
  process.env.IP_GEO_LOOKUP_DISABLED = "1";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "hl-ip2location-"));
  process.env.GEOLITE2_DIR = dir;
  vi.resetModules();
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  process.env = ORIGINAL_ENV;
  vi.restoreAllMocks();
});

function placeLite() {
  for (const f of ["IP2LOCATION-LITE-DB11.MMDB", "IP2LOCATION-LITE-ASN.MMDB"]) {
    fs.copyFileSync(path.join(LITE_DIR!, f), path.join(dir, f));
  }
}

describe("offlineGeoReady with IP2Location LITE", () => {
  it("is false for an empty directory", async () => {
    const { offlineGeoReady } = await import("../geo");
    expect(offlineGeoReady()).toBe(false);
  });

  it("is true when only the IP2Location LITE DB11 file is present", async () => {
    fs.writeFileSync(path.join(dir, "IP2LOCATION-LITE-DB11.MMDB"), "");
    const { offlineGeoReady } = await import("../geo");
    expect(offlineGeoReady()).toBe(true);
  });

  it("is true when a keyless-build .empty marker sits beside the LITE file", async () => {
    fs.writeFileSync(path.join(dir, ".empty"), "");
    fs.writeFileSync(path.join(dir, "IP2LOCATION-LITE-DB11.MMDB"), "");
    const { offlineGeoReady } = await import("../geo");
    expect(offlineGeoReady()).toBe(true);
  });

  it("keeps the GeoLite2 rule: .empty beside GeoLite2-City.mmdb is not ready", async () => {
    fs.writeFileSync(path.join(dir, ".empty"), "");
    fs.writeFileSync(path.join(dir, "GeoLite2-City.mmdb"), "");
    const { offlineGeoReady } = await import("../geo");
    expect(offlineGeoReady()).toBe(false);
  });
});

describe.skipIf(!haveLite)(
  "lookups against the real IP2Location LITE files",
  () => {
    const cases: Array<[string, string, number, string]> = [
      ["8.8.8.8", "Mountain View, US", 15169, "Google LLC"],
      ["1.1.1.1", "Brisbane, AU", 13335, "CloudFlare Inc"],
      ["9.9.9.9", "Berkeley, US", 19281, "QUAD9"],
      ["2001:4860:4860::8888", "Mountain View, US", 15169, "Google LLC"],
    ];

    it.each(cases)(
      "resolves %s offline to %s / AS%i",
      async (ip, location, asn, carrier) => {
        placeLite();
        const fetchSpy = vi.fn();
        vi.stubGlobal("fetch", fetchSpy);
        const { lookupIpGeo, lookupIpAsn, offlineGeoReady } =
          await import("../geo");
        expect(offlineGeoReady()).toBe(true);
        expect(await lookupIpGeo(ip)).toEqual({ location, asn, carrier });
        expect(lookupIpAsn(ip)).toEqual({ asn, carrier });
        expect(fetchSpy).not.toHaveBeenCalled();
      },
    );

    it("returns nulls for a private address", async () => {
      placeLite();
      const { lookupIpGeo } = await import("../geo");
      expect(await lookupIpGeo("10.0.0.1")).toEqual({
        location: null,
        asn: null,
        carrier: null,
      });
    });
  },
);
