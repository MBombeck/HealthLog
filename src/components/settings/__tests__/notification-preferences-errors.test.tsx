/**
 * Settings > Notifications reads one preferences payload for every card and
 * the per-channel group. A failed read is said once for the page, and
 * several failed writes are one toast: never a line per card or per switch.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/settings/notifications",
  useSearchParams: () => new URLSearchParams(),
}));

type MutationOptions = {
  onError?: (error: Error, vars: unknown, context: unknown) => void;
};
const { mutations, setQueryData, toastError, state } = vi.hoisted(() => ({
  mutations: [] as MutationOptions[],
  setQueryData: vi.fn(),
  toastError: vi.fn((..._args: unknown[]) => "t"),
  state: { query: {} as Record<string, unknown> },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ ...state.query, refetch: vi.fn() }),
  useQueryClient: () => ({
    cancelQueries: vi.fn(),
    getQueryData: vi.fn(),
    setQueryData,
    invalidateQueries: vi.fn(),
  }),
  useMutation: (options: MutationOptions) => {
    mutations.push(options);
    return { mutate: vi.fn(), isPending: false };
  },
}));

vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { error: toastError }),
}));

vi.mock("@/hooks/use-mounted", () => ({ useMounted: () => true }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "u1", username: "t", role: "USER" },
    isAuthenticated: true,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));

import { Activity, CloudOff, ShieldAlert } from "lucide-react";

import { I18nProvider } from "@/lib/i18n/context";
import { EventSwitchCard } from "../event-switch-card";
import { NotificationMatrix } from "../notification-matrix";
import { NotificationsSection } from "../notifications-section";

const LOAD_ERROR = "Notification preferences could not be loaded.";

beforeEach(() => {
  mutations.length = 0;
  setQueryData.mockClear();
  toastError.mockClear();
});

describe("Settings > Notifications errors", () => {
  it("says a failed preferences read once for the page", () => {
    state.query = {
      data: undefined,
      isLoading: false,
      isError: true,
      isSuccess: false,
      error: new Error("down"),
    };
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <NotificationsSection />
      </I18nProvider>,
    );
    expect(html.split(LOAD_ERROR)).toHaveLength(2);
  });

  it("says several failed saves in one toast and rolls each switch back", () => {
    const prev = { channels: [], preferences: [], eventTypes: [] };
    const channel = {
      id: "c1",
      label: "Telegram",
      enabled: true,
      globallyEnabled: true,
    };
    state.query = {
      data: {
        channels: [channel, { ...channel, id: "c2", label: "ntfy" }],
        preferences: [],
        eventTypes: ["SECURITY_ALERT", "MEASUREMENT_ANOMALY", "SYNC_STALLED"],
      },
      isLoading: false,
      isError: false,
      isSuccess: true,
    };
    renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <EventSwitchCard
          eventType="SECURITY_ALERT"
          anchor="a"
          icon={ShieldAlert}
          isAuthenticated
        />
        <EventSwitchCard
          eventType="MEASUREMENT_ANOMALY"
          anchor="b"
          icon={Activity}
          isAuthenticated
        />
        <EventSwitchCard
          eventType="SYNC_STALLED"
          anchor="c"
          icon={CloudOff}
          isAuthenticated
        />
        <NotificationMatrix isAuthenticated />
      </I18nProvider>,
    );
    // Card switches, their channel switches and the per-channel group.
    expect(mutations.length).toBeGreaterThanOrEqual(7);
    for (const m of mutations) {
      m.onError?.(new Error("save failed"), {}, { prev });
    }
    expect(toastError).toHaveBeenCalledTimes(mutations.length);
    const ids = new Set(
      toastError.mock.calls.map((call) => (call[1] as { id?: string })?.id),
    );
    expect(ids.size).toBe(1);
    expect([...ids][0]).toBeTruthy();
    // Every optimistic channel switch is put back to what it was.
    expect(setQueryData).toHaveBeenCalledWith(expect.anything(), prev);
  });
});
