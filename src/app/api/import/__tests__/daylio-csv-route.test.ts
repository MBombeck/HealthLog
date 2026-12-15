/**
 * The request side of `/api/import/daylio-csv` (#1694): the mood module's
 * gate, the strict query, the mood and tag maps in the form beside the file
 * (never in the address, where a proxy logs them), the whole-file refusal of
 * a file that is not a Daylio export, and the audit row only for a real
 * import.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  checkRateLimit: vi.fn(),
  requireModuleEnabled: vi.fn(),
  importDaylioCsv: vi.fn(),
  auditLog: vi.fn(),
}));

vi.mock("@/lib/auth/session", () => ({
  getSession: vi.fn(async () => ({
    session: { id: "sess-1", expiresAt: new Date(Date.now() + 3_600_000) },
    user: { id: "user-1", username: "u", role: "USER", locale: "en" },
  })),
}));
vi.mock("@/lib/logging/transports", () => ({ emitIfSampled: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({ get: () => null })),
  cookies: vi.fn(async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  })),
}));
vi.mock("@/lib/auth/audit", () => ({ auditLog: mocks.auditLog }));
vi.mock("@/lib/rate-limit", () => ({ checkRateLimit: mocks.checkRateLimit }));
vi.mock("@/lib/modules/gate", () => ({
  requireModuleEnabled: mocks.requireModuleEnabled,
}));
vi.mock("@/lib/tz/resolver", () => ({
  resolveUserTimezone: vi.fn(async () => "Europe/Berlin"),
}));
vi.mock("@/lib/import/daylio-csv", () => ({
  importDaylioCsv: mocks.importDaylioCsv,
}));

import { RecordImportRefusal } from "@/lib/import/record-import-report";
import { POST } from "../daylio-csv/route";

const RESULT = {
  kind: "daylio",
  dryRun: false,
  rows: 2,
  valid: 2,
  inserted: 2,
  duplicates: 0,
  failed: 0,
  errors: [],
  errorsTruncated: false,
  preview: [],
};

const CSV = "full_date,time,mood\n2025-03-01,21:40,good\n";

function post(query: string, fields: Record<string, string> = {}) {
  const form = new FormData();
  form.set("file", new Blob([CSV], { type: "text/csv" }), "daylio.csv");
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return (POST as unknown as (r: NextRequest) => Promise<Response>)(
    new NextRequest(`http://localhost/api/import/daylio-csv?${query}`, {
      method: "POST",
      body: form,
    }),
  );
}

function postRaw(type: string) {
  return (POST as unknown as (r: NextRequest) => Promise<Response>)(
    new NextRequest("http://localhost/api/import/daylio-csv", {
      method: "POST",
      headers: { "content-type": type },
      body: CSV,
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.checkRateLimit.mockResolvedValue({ allowed: true });
  mocks.requireModuleEnabled.mockResolvedValue({ enabled: true });
  mocks.importDaylioCsv.mockResolvedValue(RESULT);
});

describe("POST /api/import/daylio-csv", () => {
  it("answers the mood module's gate before reading the file", async () => {
    mocks.requireModuleEnabled.mockResolvedValue({
      enabled: false,
      response: new Response(null, { status: 403 }),
    });
    expect((await post("dryRun=1")).status).toBe(403);
    expect(mocks.requireModuleEnabled).toHaveBeenCalledWith("user-1", "mood");
    expect(mocks.importDaylioCsv).not.toHaveBeenCalled();
  });

  it("refuses an unknown parameter and an unreadable mood or tag map", async () => {
    for (const q of ["dryrun=1", "delimiter=comma"]) {
      expect((await post(q)).status).toBe(422);
    }
    for (const fields of [
      { moods: "{not-json" },
      { moods: '{"tired":6}' },
      { tags: "{not-json" },
      { tags: '{"gym":3}' },
      { note: "x" },
    ] as Array<Record<string, string>>) {
      expect((await post("", fields)).status).toBe(422);
    }
    expect(mocks.importDaylioCsv).not.toHaveBeenCalled();
  });

  it("refuses the maps in the address, where a proxy would log them", async () => {
    for (const q of [
      `moods=${encodeURIComponent('{"müde":2}')}`,
      `tags=${encodeURIComponent('{"Therapy":"worked_out"}')}`,
    ]) {
      expect((await post(q)).status).toBe(422);
    }
    expect(mocks.importDaylioCsv).not.toHaveBeenCalled();
  });

  it("hands the mood and tag maps, the date order and the account zone on", async () => {
    const res = await post("dateOrder=dmy", {
      moods: '{"müde":2,"Super":5}',
      tags: '{"Gym":"worked_out"}',
    });
    expect(res.status).toBe(200);
    const args = mocks.importDaylioCsv.mock.calls[0][0];
    expect(args.tz).toBe("Europe/Berlin");
    expect(args.query).toEqual({
      dryRun: false,
      dateOrder: "dmy",
      moods: { müde: 2, Super: 5 },
      tags: { Gym: "worked_out" },
    });
    expect(mocks.auditLog).toHaveBeenCalledWith(
      "import.daylio.csv",
      expect.objectContaining({ userId: "user-1" }),
    );
  });

  it("checks without an audit row and on the preview bucket", async () => {
    await post("dryRun=1");
    expect(mocks.checkRateLimit).toHaveBeenLastCalledWith(
      "import-preview:user-1",
      30,
      3_600_000,
    );
    expect(mocks.importDaylioCsv.mock.calls[0][0].query.moods).toEqual({});
    expect(mocks.auditLog).not.toHaveBeenCalled();
  });

  it("refuses a file that is not a Daylio export as a whole", async () => {
    mocks.importDaylioCsv.mockRejectedValue(
      new RecordImportRefusal("import.daylio.not_daylio"),
    );
    const res = await post("dryRun=1");
    expect(res.status).toBe(422);
    expect((await res.json()).meta.errorCode).toBe("import.daylio.not_daylio");
  });

  it("reads the file from the form", async () => {
    await post("dryRun=1");
    const stream = mocks.importDaylioCsv.mock.calls[0][0].stream;
    expect(await new Response(stream).text()).toBe(CSV);
  });

  it("refuses a body that is not a form with the file", async () => {
    expect((await postRaw("application/json")).status).toBe(415);
    expect((await postRaw("text/csv")).status).toBe(415);
    const empty = new FormData();
    empty.set("moods", "{}");
    const res = await (
      POST as unknown as (r: NextRequest) => Promise<Response>
    )(
      new NextRequest("http://localhost/api/import/daylio-csv", {
        method: "POST",
        body: empty,
      }),
    );
    expect(res.status).toBe(422);
    expect(mocks.importDaylioCsv).not.toHaveBeenCalled();
  });
});
