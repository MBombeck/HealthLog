/**
 * The HRV assessment beside dense Garmin intraday readings.
 *
 * A Garmin account stores one nightly RMSSD summary per night and, since the
 * intraday import, thousands of `intraday:hrv:` readings on the same type.
 * The HRV assessment must answer 200 with both present, and an account whose
 * HRV is RMSSD only must get the `insufficient` flag the card reads.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { enterState, resetWorld } from "./ai-optional-fixtures";
import { getPrismaClient } from "./setup";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

vi.mock("@/lib/ai/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/provider")>()),
  resolveProviderChain: vi.fn().mockResolvedValue([
    {
      providerType: "anthropic",
      instance: {
        type: "anthropic",
        generateCompletion: vi.fn().mockResolvedValue({
          content: JSON.stringify({ summary: "Your HRV is steady." }),
          model: "test-model",
          tokensUsed: 42,
        }),
      },
    },
  ]),
}));

const DAY = 24 * 3_600_000;

async function seed(userId: string): Promise<void> {
  const prisma = getPrismaClient();
  const base = Date.now() - 20 * DAY;
  const rows: Array<Record<string, unknown>> = [];
  for (let d = 0; d < 20; d++) {
    const night = base + d * DAY;
    rows.push({
      userId,
      type: "HRV_RMSSD",
      value: 40 + (d % 7),
      unit: "ms",
      source: "GARMIN",
      measuredAt: new Date(night + 30_000),
      externalId: `garmin:hrv:${d}`,
    });
    for (let i = 0; i < 480; i++) {
      const at = night + i * 60_000;
      rows.push({
        userId,
        type: "HRV_RMSSD",
        value: 30 + ((i * 7) % 40),
        unit: "ms",
        source: "GARMIN",
        measuredAt: new Date(at),
        externalId: `intraday:hrv:${at}`,
      });
    }
  }
  await prisma.measurement.createMany({ data: rows as never });
}

beforeEach(async () => {
  await resetWorld();
});

describe("generation", () => {
  it("builds the snapshot beside the dense rows", async () => {
    const world = await enterState("S0", async (id) => {
      await seed(id);
      const prisma = getPrismaClient();
      const base = Date.now() - 20 * DAY;
      await prisma.measurement.createMany({
        data: Array.from({ length: 20 }, (_, d) => ({
          userId: id,
          type: "HEART_RATE_VARIABILITY" as const,
          value: 50 + d,
          unit: "ms",
          source: "APPLE_HEALTH" as const,
          measuredAt: new Date(base + d * DAY),
        })),
      });
    });
    const { generateMetricStatus } =
      await import("@/lib/insights/metric-status");
    const r = await generateMetricStatus({
      metric: "HEART_RATE_VARIABILITY",
      userId: world.recordId,
      locale: "en",
    });
    expect(r).toMatchObject({ text: "Your HRV is steady." });
  });
});

describe("HRV assessment with dense intraday readings", () => {
  it("answers 200 and flags an RMSSD-only account as insufficient", async () => {
    const world = await enterState("S0", seed);
    const { encrypt } = await import("@/lib/crypto");
    await getPrismaClient().user.update({
      where: { id: world.recordId },
      data: { aiAnthropicKeyEncrypted: encrypt("sk-ant-integration") },
    });
    const { GET } = await import("@/app/api/insights/metric-status/route");
    const res = await GET(
      new NextRequest(
        "http://localhost/api/insights/metric-status?metric=HEART_RATE_VARIABILITY",
      ),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    // Only RMSSD rows exist; the assessment reads SDNN and says so in the
    // envelope the client reads as "nothing to assess".
    expect(body.data).toMatchObject({ insufficient: true, text: null });
  });
});
