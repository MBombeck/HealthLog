/**
 * The second of two deletes finds the row, then has nothing left to remove.
 * Prisma raises P2025 for it, which every route without its own catch turned
 * into a 500 and an error report.
 */
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/logging/transports", () => ({ emitIfSampled: vi.fn() }));
const report = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@/lib/monitoring/glitchtip", () => ({ sendGlitchtipEvent: report }));

import { apiHandler } from "@/lib/api-handler";

const gone = Object.assign(new Error("No record was found for a delete."), {
  code: "P2025",
});

async function answer(method: string, error: unknown) {
  const route = apiHandler(async (_request: NextRequest): Promise<Response> => {
    throw error;
  });
  return (await route(new NextRequest("http://localhost/api/x", { method })))
    .status;
}

describe("a row that is already gone", () => {
  it("answers a delete with 404 and reports nothing", async () => {
    expect(await answer("DELETE", gone)).toBe(404);
    expect(report).not.toHaveBeenCalled();
  });

  it("stays a fault anywhere else", async () => {
    expect(await answer("PATCH", gone)).toBe(500);
    expect(await answer("DELETE", new Error("connection lost"))).toBe(500);
  });
});
