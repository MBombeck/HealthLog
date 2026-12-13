import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The reminder check runs every 15 minutes. Its tile used to render only
 * once the first check had run, so the status grid grew by a row a few
 * minutes after every restart and the page moved under whoever had it open
 * (and the phone page-height budget failed or passed by the clock). The tile
 * is always there; before the first check it says so.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/system-status",
}));

const lastReminderCheck: { current: string | null } = { current: null };

vi.mock("@tanstack/react-query", () => ({
  useQuery: ({ queryKey }: { queryKey: readonly unknown[] }) => {
    if (queryKey[0] === "admin" && queryKey[1] === "status") {
      return {
        data: {
          version: "1.51.0",
          nodeVersion: "v22.0.0",
          gitCommit: "abc1234",
          buildTime: "2026-12-01T00:00:00.000Z",
          startTime: "2026-12-01T00:00:00.000Z",
          database: "connected",
          memory: { heapLimitMb: 1024, low: false, belowFloor: false },
          worker: {
            running: true,
            startedAt: null,
            lastHeartbeat: null,
            lastReminderCheck: lastReminderCheck.current,
            lastWithingsSync: null,
            lastInsightsRun: null,
            jobsProcessed: 0,
          },
          failingJobs: { windowHours: 72, queues: [] },
          counts: {
            users: 1,
            measurements: 0,
            medications: 0,
            intakeEvents: 0,
            activeTokens: 0,
            activeSessions: 1,
          },
          integrations: { umami: null, glitchtip: null, webPush: null },
          geo: {
            lookup: "offline",
            providerChosen: false,
            providerHost: "ipwho.is",
          },
        },
        isLoading: false,
        isError: false,
        refetch: vi.fn(),
      };
    }
    return { data: null, isLoading: false, isError: false, refetch: vi.fn() };
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
  }),
}));

import { I18nProvider } from "@/lib/i18n/context";
import { SystemStatusSection } from "../system-status-section";

function tiles(): string[] {
  const html = renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <SystemStatusSection />
    </I18nProvider>,
  );
  expect(html).toContain('data-slot="system-status-grid"');
  return html.match(/data-slot="stat-tile"/g) ?? [];
}

describe("system status: last reminder check", () => {
  it("keeps the tile before the first check, saying it has not run", () => {
    lastReminderCheck.current = null;
    const before = tiles();
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <SystemStatusSection />
      </I18nProvider>,
    );
    expect(html).toContain("Last reminder check");
    expect(html).toContain("Not yet");

    lastReminderCheck.current = "2026-12-01T00:15:00.000Z";
    const after = tiles();
    // The grid does not grow when the first check lands.
    expect(after.length).toBe(before.length);
  });
});
