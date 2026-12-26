/**
 * The native apps' insight cards are the overview's alerts and nothing of
 * their own: the route once read the record a second time, so a pregnancy, a
 * medication with nothing due or a second scale read differently on the phone.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/insights/comprehensive-overview/overview", () => ({
  readComprehensiveOverview: vi.fn(),
}));
vi.mock("@/lib/rate-limit", () => ({ checkAnalyticsReadRateLimit: vi.fn() }));
// The mock of the module gate stays so a test can prove the AI analysis
// opt-out is never consulted.
vi.mock("@/lib/modules/gate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/modules/gate")>()),
  requireModuleEnabled: vi.fn(),
  resolveModuleMap: vi.fn(),
}));
vi.mock("@/lib/auth/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lib/auth/audit", () => ({ auditLog: vi.fn() }));
vi.mock("@/lib/logging/transports", () => ({ emitIfSampled: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({ get: () => null })),
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));

import { GET } from "../route";
import { scanSourceMatches } from "@/__tests__/helpers/source-files";
import { generateAlertSpecs } from "@/lib/analytics/health-alerts";
import { getSession } from "@/lib/auth/session";
import { readComprehensiveOverview } from "@/lib/insights/comprehensive-overview/overview";
import { requireModuleEnabled, resolveModuleMap } from "@/lib/modules/gate";
import { checkAnalyticsReadRateLimit } from "@/lib/rate-limit";

const ALERTS = generateAlertSpecs({
  bpAvgSys: 180,
  bpAvgDia: 110,
  medications: [{ name: "Fixture", compliance7: 50, compliance30: 60 }],
});

function signIn() {
  vi.mocked(getSession).mockResolvedValue({
    session: { id: "sess-1", expiresAt: new Date(Date.now() + 3_600_000) },
    user: { id: "user-1", username: "fixture", role: "USER", locale: "en" },
  } as never);
}

async function read() {
  const res = await (GET as unknown as (r: NextRequest) => Promise<Response>)(
    new NextRequest("http://localhost/api/insights/cards"),
  );
  return { status: res.status, cards: (await res.json()).data };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(resolveModuleMap).mockResolvedValue({} as never);
  vi.mocked(checkAnalyticsReadRateLimit).mockResolvedValue({
    allowed: true,
  } as never);
  vi.mocked(readComprehensiveOverview).mockResolvedValue({
    body: { alerts: ALERTS },
    revalidating: false,
  } as never);
});

describe("GET /api/insights/cards", () => {
  it("needs a session", async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    expect((await read()).status).toBe(401);
  });

  it("answers with one worded card per alert of the overview", async () => {
    signIn();
    const { status, cards } = await read();
    expect(status).toBe(200);
    expect(cards).toHaveLength(ALERTS.length);
    expect(cards.map((c: { severity: string }) => c.severity)).toEqual([
      "alert",
      "caution",
    ]);
    // A native decoder needs both texts, and no model wrote them.
    for (const card of cards) {
      expect(card.provider).toBe("rules");
      expect(card.title).toEqual(expect.any(String));
      expect(card.summary).toEqual(expect.any(String));
    }
    expect(requireModuleEnabled).not.toHaveBeenCalled();
  });

  it("names no medication while the Medications module is off", async () => {
    signIn();
    vi.mocked(resolveModuleMap).mockResolvedValue({
      medications: false,
    } as never);
    const { cards } = await read();
    expect(cards).toHaveLength(ALERTS.length - 1);
    expect(JSON.stringify(cards)).not.toContain("Fixture");
  });

  it("shares the analytics read budget", async () => {
    signIn();
    vi.mocked(checkAnalyticsReadRateLimit).mockResolvedValue({
      allowed: false,
    } as never);
    expect((await read()).status).toBe(429);
    expect(readComprehensiveOverview).not.toHaveBeenCalled();
  });
});

describe("the alert rules", () => {
  it("are fed in one place", () => {
    const callers = scanSourceMatches("src", /\bgenerateAlertSpecs\(\{/g, {
      fileFloor: 1000,
      matchFloor: 1,
      include: (file) => !file.includes("__tests__"),
    }).map(({ file }) => file);
    expect(callers).toEqual(["lib/insights/comprehensive-overview/build.ts"]);
  });
});
