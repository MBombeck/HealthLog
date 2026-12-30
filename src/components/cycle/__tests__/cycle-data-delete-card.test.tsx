/**
 * "Delete all cycle data": when the card is offered, and what the deletion
 * evicts. The route itself is held by `tests/integration/cycle-purge.test.ts`.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import { invalidateCycleDataPurge, queryKeys } from "@/lib/query-keys";

interface Caps {
  inSharedRecord: boolean;
  recordKind: string;
  level: string | null;
  sections: string[] | null;
}
const OWN: Caps = {
  inSharedRecord: false,
  recordKind: "self",
  level: null,
  sections: null,
};
const state = vi.hoisted(() => ({
  caps: null as unknown,
  modules: {} as Record<string, boolean>,
}));
vi.mock("@/hooks/use-record-capabilities", () => ({
  useRecordCapabilities: () => state.caps,
}));
vi.mock("@/hooks/use-auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-auth")>()),
  useAuth: () => ({ user: { modules: state.modules }, isAuthenticated: true }),
}));

import { AdvancedSection } from "@/components/settings/advanced-section";
import { CycleDataDeleteCard } from "../cycle-data-delete-card";

function render(ui: React.ReactNode, hasCycleData?: boolean, caps = OWN) {
  state.caps = caps;
  const client = new QueryClient();
  if (hasCycleData !== undefined) {
    client.setQueryData(queryKeys.cyclePrefs(), {
      hasCycleData,
      cycleDataDeletedAt: null,
    });
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">{ui}</I18nProvider>
    </QueryClientProvider>,
  );
}

const CARD = "cycle-data-delete-card";

describe("<CycleDataDeleteCard>", () => {
  it("is offered on one's own record while cycle data is stored", () => {
    const html = render(<CycleDataDeleteCard />, true);
    expect(html).toContain(CARD);
    expect(html).toContain("Delete all cycle data");
  });

  it("is absent with nothing stored, and until the server has said so", () => {
    expect(render(<CycleDataDeleteCard />, false)).toBe("");
    expect(render(<CycleDataDeleteCard />)).toBe("");
  });

  it("follows the route's rule in another record", () => {
    const inside = (recordKind: string, level: string): Caps => ({
      inSharedRecord: true,
      recordKind,
      level,
      sections: null,
    });
    // An adult's record refuses every delegate, MANAGE included.
    for (const level of ["read", "write", "manage"]) {
      expect(
        render(<CycleDataDeleteCard />, true, inside("shared", level)),
      ).toBe("");
    }
    // The guardian of a managed profile holds the owner's rights there.
    expect(
      render(<CycleDataDeleteCard />, true, inside("managed", "manage")),
    ).toContain(CARD);
  });
});

describe("Settings, Advanced", () => {
  it("offers it only while cycle tracking is off", () => {
    state.modules = { cycle: false };
    expect(render(<AdvancedSection />, true)).toContain(CARD);
    state.modules = { cycle: true };
    expect(render(<AdvancedSection />, true)).not.toContain(CARD);
  });
});

describe("invalidateCycleDataPurge", () => {
  it("drops the cycle reads and marks every other surface stale", async () => {
    const client = new QueryClient();
    const cycle = queryKeys.cycleCalendar("2026-01-01", "2026-01-31");
    const others = [
      queryKeys.dashboardSnapshot(),
      queryKeys.dailyDigest(),
      queryKeys.emergencyCard(),
      queryKeys.insightsRoot(),
      queryKeys.dayRoot(),
      queryKeys.timelineRoot(),
    ];
    for (const key of [cycle, ...others]) client.setQueryData(key, {});
    await invalidateCycleDataPurge(client);
    expect(client.getQueryData(cycle)).toBeUndefined();
    for (const key of others) {
      expect(client.getQueryState(key)?.isInvalidated, String(key)).toBe(true);
    }
  });
});
