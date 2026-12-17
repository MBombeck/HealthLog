/**
 * v1.4.25 — integration coverage for the PUT
 * `/api/dashboard/widgets` endpoint with realistic full-layout payloads.
 *
 * Root-cause this suite pins:
 *   Settings → Dashboard's Save button stopped persisting once the user
 *   had touched any per-chart overlay popover. The widgets-route Zod
 *   schema used `z.record(z.enum(CHART_OVERLAY_KEYS), …)` which under
 *   Zod v4 demands every enum key to be present. Real-world payloads
 *   carry one or two chart keys (the ones the user actually flipped),
 *   so every Save click 422'd with
 *   `expected: object, path: ["chartOverlayPrefs", "<missing-key>"]`
 *   and the toast surfaced "Layout konnte nicht gespeichert werden".
 *
 * The fix switched to `z.partialRecord(...)` so partial maps round-trip
 * cleanly. Coverage also pins the newer nested `rangePoints` contract:
 * omission preserves the stored choice, valid overrides win, and values
 * outside the closed range-point set are rejected.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";
import { expectSanitisedIssue } from "./zod-issue-shape";
import { DEFAULT_DASHBOARD_LAYOUT } from "@/lib/dashboard-layout";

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
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function seedUser(): Promise<{ userId: string }> {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: "dashboard-save-user",
      email: "dashboard-save@example.test",
      role: "USER",
    },
  });
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  cookieJar.set("healthlog_session", session.id);
  return { userId: user.id };
}

function buildClientPayload(
  overrides: Partial<{
    chartOverlayPrefs: Record<string, unknown>;
  }>,
) {
  return {
    version: 1,
    widgets: DEFAULT_DASHBOARD_LAYOUT.widgets.map((w) => ({
      id: w.id,
      visible: w.visible,
      tileVisible: w.tileVisible ?? w.visible,
      order: w.order,
    })),
    comparisonBaseline: "none" as const,
    ...overrides,
  };
}

describe("PUT /api/dashboard/widgets — Save persists full layouts", () => {
  it("accepts a partial chartOverlayPrefs map (single chart key)", async () => {
    const { userId } = await seedUser();
    const { PUT, GET } = await import("@/app/api/dashboard/widgets/route");

    // Realistic Save click: the user flipped the weight chart's tile
    // toggle from Settings → Dashboard. The cached layout has a single
    // per-chart entry (the BP chart popover the user opened earlier).
    const body = buildClientPayload({
      chartOverlayPrefs: {
        bp: {
          showTrendIndicator: true,
          showTrendArrow: false,
          showTargetRange: false,
          comparisonBaseline: "lastMonth",
        },
      },
    });

    const putRes = await (PUT as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    expect(putRes.status).toBe(200);

    // Sanity: the row actually landed in the DB.
    const stored = await getPrismaClient().user.findUniqueOrThrow({
      where: { id: userId },
      select: { dashboardWidgetsJson: true },
    });
    expect(stored.dashboardWidgetsJson).toBeTruthy();

    // Follow-up GET surfaces the saved per-chart prefs end-to-end.
    const getRes = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets"),
    );
    const getBody = (await getRes.json()) as {
      data: { chartOverlayPrefs?: Record<string, unknown> };
    };
    expect(getBody.data.chartOverlayPrefs).toMatchObject({
      bp: {
        showTrendIndicator: true,
        showTrendArrow: false,
        showTargetRange: false,
      },
    });
  });

  it("preserves per-chart comparisonBaseline through a Settings save", async () => {
    const { userId } = await seedUser();
    const { PUT, GET } = await import("@/app/api/dashboard/widgets/route");

    // Step 1: the user set the BP chart's comparisonBaseline = lastMonth
    // via the chart popover. Seed it directly to skip the popover route.
    const seededLayout = {
      version: 1,
      widgets: DEFAULT_DASHBOARD_LAYOUT.widgets,
      comparisonBaseline: "none",
      chartOverlayPrefs: {
        bp: {
          showTrendIndicator: false,
          showTrendArrow: false,
          showTargetRange: false,
          comparisonBaseline: "lastMonth",
        },
      },
    };
    await getPrismaClient().user.update({
      where: { id: userId },
      data: {
        dashboardWidgetsJson: seededLayout as never,
      },
    });

    // Step 2: the user opens Settings → Dashboard and clicks Save.
    // The client posts back the layout it loaded — including the BP
    // chart's `comparisonBaseline: "lastMonth"` (which the resolver
    // re-emits on every GET).
    const putBody = {
      version: 1,
      widgets: seededLayout.widgets,
      comparisonBaseline: "none",
      chartOverlayPrefs: {
        bp: {
          showTrendIndicator: false,
          showTrendArrow: false,
          showTargetRange: false,
          comparisonBaseline: "lastMonth",
        },
      },
    };
    const putRes = await (PUT as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(putBody),
      }),
    );
    expect(putRes.status).toBe(200);

    // Step 3: GET — the per-chart comparisonBaseline must still be
    // "lastMonth". With the previous `z.record(enum, …)` schema, Zod
    // would either reject the save outright (incomplete record) OR
    // strip the `comparisonBaseline` field, both of which wiped the
    // user's per-chart toggle.
    const getRes = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets"),
    );
    const getBody = (await getRes.json()) as {
      data: {
        chartOverlayPrefs?: Record<string, { comparisonBaseline?: string }>;
      };
    };
    expect(getBody.data.chartOverlayPrefs?.bp?.comparisonBaseline).toBe(
      "lastMonth",
    );
  });

  it("preserves a stored per-chart rangePoints value when the full-layout payload omits it", async () => {
    const { userId } = await seedUser();
    const { PUT, GET } = await import("@/app/api/dashboard/widgets/route");

    await getPrismaClient().user.update({
      where: { id: userId },
      data: {
        dashboardWidgetsJson: {
          ...DEFAULT_DASHBOARD_LAYOUT,
          chartOverlayPrefs: {
            bp: {
              showTrendIndicator: false,
              showTrendArrow: false,
              showTargetRange: false,
              comparisonBaseline: "none",
              rangePoints: 90,
            },
          },
        } as never,
      },
    });

    const putRes = await (PUT as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          buildClientPayload({
            chartOverlayPrefs: {
              bp: {
                showTrendIndicator: true,
                showTrendArrow: false,
                showTargetRange: false,
                comparisonBaseline: "lastMonth",
              },
            },
          }),
        ),
      }),
    );
    expect(putRes.status).toBe(200);

    const getRes = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets"),
    );
    const getBody = (await getRes.json()) as {
      data: {
        chartOverlayPrefs?: Record<string, { rangePoints?: number }>;
      };
    };
    expect(getBody.data.chartOverlayPrefs?.bp?.rangePoints).toBe(90);
  });

  it("shows a 1.50 ring choice as three until a save chooses four", async () => {
    const { userId } = await seedUser();
    const { PUT, GET } = await import("@/app/api/dashboard/widgets/route");
    const four = [
      "HEALTH_SCORE",
      "RECOVERY_SCORE",
      "SLEEP_SCORE",
      "MED_COMPLIANCE",
    ];
    await getPrismaClient().user.update({
      where: { id: userId },
      data: {
        dashboardWidgetsJson: {
          ...DEFAULT_DASHBOARD_LAYOUT,
          selectedScoreRings: four.slice(1),
          heroRingOrder: four,
        } as never,
      },
    });
    const put = (body: unknown) =>
      (PUT as (req: Request) => Promise<Response>)(
        new Request("http://localhost/api/dashboard/widgets", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    const read = async () =>
      (
        (await (
          await (GET as (req: Request) => Promise<Response>)(
            new Request("http://localhost/api/dashboard/widgets"),
          )
        ).json()) as {
          data: { heroRingOrder: string[]; heroRingsVersion?: number };
        }
      ).data;

    expect((await read()).heroRingOrder).toEqual(four.slice(0, 3));

    // A save that leaves the rings alone keeps the 1.50 reading.
    expect(
      (await put({ version: 1, comparisonBaseline: "lastYear" })).status,
    ).toBe(200);
    const untouched = await read();
    expect(untouched.heroRingOrder).toEqual(four.slice(0, 3));
    expect(untouched.heroRingsVersion).toBeUndefined();

    // A save that carries the order is a 1.51 choice, four rings included.
    expect(
      (
        await put({
          version: 1,
          selectedScoreRings: four.slice(1),
          heroRingOrder: four,
        })
      ).status,
    ).toBe(200);
    const chosen = await read();
    expect(chosen.heroRingOrder).toEqual(four);
    expect(chosen.heroRingsVersion).toBe(2);
  });

  it("drops a stored pin on the next save and keeps the tile on", async () => {
    const { userId } = await seedUser();
    const { PUT, GET } = await import("@/app/api/dashboard/widgets/route");

    await getPrismaClient().user.update({
      where: { id: userId },
      data: {
        dashboardWidgetsJson: {
          ...DEFAULT_DASHBOARD_LAYOUT,
          widgets: DEFAULT_DASHBOARD_LAYOUT.widgets.map((w) =>
            w.id === "sleep" ? { ...w, pinned: true } : w,
          ),
        } as never,
      },
    });

    // The default widgets, none of them carrying `pinned`.
    const putRes = await (PUT as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildClientPayload({})),
      }),
    );
    expect(putRes.status).toBe(200);

    const getRes = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets"),
    );
    const getBody = (await getRes.json()) as {
      data: { widgets: Array<{ id: string; pinned?: boolean }> };
    };
    expect(getBody.data.widgets.some((w) => "pinned" in w)).toBe(false);
    expect(
      (
        getBody.data.widgets as Array<{ id: string; tileVisible?: boolean }>
      ).find((w) => w.id === "sleep")?.tileVisible,
    ).toBe(true);
  });

  it("preserves the night timeline's stored lines when the full-layout payload omits them (#1419)", async () => {
    const { userId } = await seedUser();
    const { PUT, GET } = await import("@/app/api/dashboard/widgets/route");

    await getPrismaClient().user.update({
      where: { id: userId },
      data: {
        dashboardWidgetsJson: {
          ...DEFAULT_DASHBOARD_LAYOUT,
          chartOverlayPrefs: {
            sleepNight: {
              showTrendIndicator: false,
              showTrendArrow: false,
              showTargetRange: false,
              comparisonBaseline: "none",
              overlayLines: ["pulse", "spo2"],
            },
          },
        } as never,
      },
    });

    const putRes = await (PUT as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          buildClientPayload({
            chartOverlayPrefs: {
              sleepNight: {
                showTrendIndicator: false,
                showTrendArrow: false,
                showTargetRange: false,
              },
            },
          }),
        ),
      }),
    );
    expect(putRes.status).toBe(200);

    const getRes = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets"),
    );
    const getBody = (await getRes.json()) as {
      data: {
        chartOverlayPrefs?: Record<string, { overlayLines?: string[] }>;
      };
    };
    expect(getBody.data.chartOverlayPrefs?.sleepNight?.overlayLines).toEqual([
      "pulse",
      "spo2",
    ]);
  });

  it("honors an explicit valid per-chart rangePoints override", async () => {
    const { userId } = await seedUser();
    const { PUT, GET } = await import("@/app/api/dashboard/widgets/route");

    await getPrismaClient().user.update({
      where: { id: userId },
      data: {
        dashboardWidgetsJson: {
          ...DEFAULT_DASHBOARD_LAYOUT,
          chartOverlayPrefs: {
            bp: {
              showTrendIndicator: false,
              showTrendArrow: false,
              showTargetRange: false,
              comparisonBaseline: "none",
              rangePoints: 90,
            },
          },
        } as never,
      },
    });

    const putRes = await (PUT as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          buildClientPayload({
            chartOverlayPrefs: {
              bp: {
                showTrendIndicator: false,
                showTrendArrow: false,
                showTargetRange: false,
                comparisonBaseline: "none",
                rangePoints: 7,
              },
            },
          }),
        ),
      }),
    );
    expect(putRes.status).toBe(200);

    const getRes = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets"),
    );
    const getBody = (await getRes.json()) as {
      data: {
        chartOverlayPrefs?: Record<string, { rangePoints?: number }>;
      };
    };
    expect(getBody.data.chartOverlayPrefs?.bp?.rangePoints).toBe(7);
  });

  it("rejects an invalid per-chart rangePoints value", async () => {
    await seedUser();
    const { PUT } = await import("@/app/api/dashboard/widgets/route");

    const res = await (PUT as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          buildClientPayload({
            chartOverlayPrefs: {
              bp: {
                showTrendIndicator: false,
                showTrendArrow: false,
                showTargetRange: false,
                comparisonBaseline: "none",
                rangePoints: 14,
              },
            },
          }),
        ),
      }),
    );

    expect(res.status).toBe(422);
    const body = (await res.json()) as {
      details: { issues: Array<{ path: string }> };
    };
    expect(body.details.issues.map((issue) => issue.path)).toContain(
      "chartOverlayPrefs.bp.rangePoints",
    );
  });

  it("accepts an empty chartOverlayPrefs map (fresh account)", async () => {
    await seedUser();
    const { PUT } = await import("@/app/api/dashboard/widgets/route");

    const body = buildClientPayload({ chartOverlayPrefs: {} });
    const res = await (PUT as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    expect(res.status).toBe(200);
  });

  // v1.4.42 — the route used to return only `issues[0].message`,
  // which forced one round-trip per wrong field during iOS contract
  // debugging. The route now returns every issue under `details.issues`
  // and keeps the refusal on the wide event (`meta.rejected_attempt`);
  // since v1.43.7 a refusal on the caller's own record no longer writes an
  // audit row.
  describe("PUT 422 — multi-issue envelope (v1.4.42 W2)", () => {
    it("surfaces TWO simultaneous validation errors", async () => {
      const { userId } = await seedUser();
      const { PUT } = await import("@/app/api/dashboard/widgets/route");

      // version=2 (literal mismatch) + widgets=[] (min(1) violation).
      const res = await (PUT as (req: Request) => Promise<Response>)(
        new Request("http://localhost/api/dashboard/widgets", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ version: 2, widgets: [] }),
        }),
      );
      expect(res.status).toBe(422);
      const body = (await res.json()) as {
        data: null;
        error: string;
        details: {
          issues: Array<{ path: string; code: string; message: string }>;
        };
      };
      expect(body.data).toBeNull();
      expect(body.error).toBe("Validation failed");
      expect(body.details.issues.length).toBe(2);
      const paths = body.details.issues.map((i) => i.path).sort();
      expect(paths).toEqual(["version", "widgets"]);

      // A refusal on the caller's own record is telemetry, not an audit
      // event: it stays on the wide event and never reaches the ledger
      // (only a delegate's refusal is filed, for the owner's feed). Give a
      // detached insert time to land before asserting it did not.
      await new Promise((r) => setTimeout(r, 300));
      const audit = await getPrismaClient().auditLog.findFirst({
        where: { userId, action: "dashboard.widgets.validation-failed" },
      });
      expect(audit).toBeNull();
    });

    it("surfaces THREE simultaneous validation errors", async () => {
      await seedUser();
      const { PUT } = await import("@/app/api/dashboard/widgets/route");

      // version wrong literal + widgets empty + comparisonBaseline not in enum.
      const res = await (PUT as (req: Request) => Promise<Response>)(
        new Request("http://localhost/api/dashboard/widgets", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            version: 99,
            widgets: [],
            comparisonBaseline: "tomorrow",
          }),
        }),
      );
      expect(res.status).toBe(422);
      const body = (await res.json()) as {
        details: { issues: Array<{ path: string; code: string }> };
      };
      expect(body.details.issues.length).toBe(3);
      const paths = body.details.issues.map((i) => i.path).sort();
      expect(paths).toEqual(["comparisonBaseline", "version", "widgets"]);
    });

    it("does not echo issue.params (privacy)", async () => {
      await seedUser();
      const { PUT } = await import("@/app/api/dashboard/widgets/route");

      const res = await (PUT as (req: Request) => Promise<Response>)(
        new Request("http://localhost/api/dashboard/widgets", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ version: 1, widgets: [] }),
        }),
      );
      expect(res.status).toBe(422);
      const body = (await res.json()) as {
        details: { issues: Array<Record<string, unknown>> };
      };
      for (const issue of body.details.issues) expectSanitisedIssue(issue);
      // The empty list is named by the schema's bound, not by what was sent.
      expect(body.details.issues).toEqual([
        expect.objectContaining({
          path: "widgets",
          code: "too_small",
          minimum: 1,
          inclusive: true,
          origin: "array",
        }),
      ]);
    });
  });

  it("widget toggle changes round-trip end-to-end", async () => {
    const { userId } = await seedUser();
    const { PUT, GET } = await import("@/app/api/dashboard/widgets/route");

    // The maintainer flips the sleep widget's chart visibility on.
    const body = buildClientPayload({
      chartOverlayPrefs: {
        bp: {
          showTrendIndicator: true,
          showTrendArrow: false,
          showTargetRange: true,
        },
      },
    });
    body.widgets = body.widgets.map((w) =>
      w.id === "sleep" ? { ...w, visible: true, tileVisible: true } : w,
    );

    const putRes = await (PUT as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    expect(putRes.status).toBe(200);

    const getRes = await (GET as (req: Request) => Promise<Response>)(
      new Request("http://localhost/api/dashboard/widgets"),
    );
    const getBody = (await getRes.json()) as {
      data: {
        widgets: Array<{ id: string; visible: boolean; tileVisible?: boolean }>;
      };
    };
    const sleep = getBody.data.widgets.find((w) => w.id === "sleep");
    expect(sleep?.visible).toBe(true);
    expect(sleep?.tileVisible).toBe(true);

    // DB row writes through.
    const stored = await getPrismaClient().user.findUniqueOrThrow({
      where: { id: userId },
      select: { dashboardWidgetsJson: true },
    });
    expect(stored.dashboardWidgetsJson).toBeTruthy();
  });
});
