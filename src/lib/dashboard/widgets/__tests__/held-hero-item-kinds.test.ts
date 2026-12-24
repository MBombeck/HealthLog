/**
 * A native client that does not know an ask-only category cannot switch it
 * off by writing back the rail kinds it knows. App builds before 1.1 rebuild
 * `enabledHeroItemKinds` from their own closed list; without the hold, the
 * first rail-kind change on such a build silently turned `feature_offer` off.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: { user: { findUnique: vi.fn() } },
}));

import { prisma } from "@/lib/db";
import {
  DEFAULT_DASHBOARD_LAYOUT,
  serializeDashboardLayout,
  type DashboardLayout,
} from "@/lib/dashboard-layout";
import { heldHeroItemKinds } from "@/lib/dashboard/widgets/held-kinds";
import { layoutToStore } from "@/lib/dashboard/widgets/merge-stored";

const RAIL_ONLY = ["dose_window", "preventive_care"] as const;

function storeWith(kinds: DashboardLayout["enabledHeroItemKinds"]) {
  const row = {
    dashboardWidgetsJson: serializeDashboardLayout({
      ...DEFAULT_DASHBOARD_LAYOUT,
      enabledHeroItemKinds: kinds,
    }),
  } as unknown as Awaited<ReturnType<typeof prisma.user.findUnique>>;
  vi.mocked(prisma.user.findUnique).mockResolvedValue(row);
}

beforeEach(() => {
  vi.mocked(prisma.user.findUnique).mockReset();
});

describe("heldHeroItemKinds", () => {
  it("holds nothing for the web", () => {
    expect(heldHeroItemKinds("cookie", null)).toEqual([]);
  });

  it("holds every ask-only category a Bearer client does not name", () => {
    expect(heldHeroItemKinds("bearer", null)).toEqual([
      "feature_offer",
      "sleep_rating",
    ]);
    expect(heldHeroItemKinds("bearer", "something_else")).toEqual([
      "feature_offer",
      "sleep_rating",
    ]);
    // An app build that knows the offers but not the sleep rating.
    expect(heldHeroItemKinds("bearer", "feature_offer")).toEqual([
      "sleep_rating",
    ]);
  });

  it("holds nothing for a Bearer client that names them all", () => {
    expect(
      heldHeroItemKinds("bearer", " feature_offer ,x, sleep_rating"),
    ).toEqual([]);
  });
});

describe("layoutToStore with held kinds", () => {
  it("keeps a stored feature_offer on when the list leaves it out", async () => {
    storeWith(["dose_window", "milestone", "feature_offer"]);
    const stored = await layoutToStore(
      "u1",
      { ...DEFAULT_DASHBOARD_LAYOUT, enabledHeroItemKinds: [...RAIL_ONLY] },
      heldHeroItemKinds("bearer", null),
    );
    expect(stored.enabledHeroItemKinds).toEqual([
      ...RAIL_ONLY,
      "feature_offer",
    ]);
  });

  it("keeps a stored feature_offer off when the list names it", async () => {
    storeWith(["dose_window"]);
    const stored = await layoutToStore(
      "u1",
      {
        ...DEFAULT_DASHBOARD_LAYOUT,
        enabledHeroItemKinds: [...RAIL_ONLY, "feature_offer"],
      },
      heldHeroItemKinds("bearer", null),
    );
    expect(stored.enabledHeroItemKinds).toEqual([...RAIL_ONLY]);
  });

  it("lets a client that declares the category switch it off", async () => {
    storeWith(["dose_window", "feature_offer"]);
    const stored = await layoutToStore(
      "u1",
      { ...DEFAULT_DASHBOARD_LAYOUT, enabledHeroItemKinds: [...RAIL_ONLY] },
      heldHeroItemKinds("bearer", "feature_offer"),
    );
    expect(stored.enabledHeroItemKinds).toEqual([...RAIL_ONLY]);
  });

  it("the web's list is taken as sent", async () => {
    storeWith(["dose_window", "feature_offer"]);
    const stored = await layoutToStore(
      "u1",
      { ...DEFAULT_DASHBOARD_LAYOUT, enabledHeroItemKinds: [...RAIL_ONLY] },
      heldHeroItemKinds("cookie", null),
    );
    expect(stored.enabledHeroItemKinds).toEqual([...RAIL_ONLY]);
  });
});
