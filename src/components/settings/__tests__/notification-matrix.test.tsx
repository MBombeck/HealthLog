import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";

/**
 * The per-channel group of Settings > Notifications (`#per-channel`), once
 * the `/notifications` page:
 *   - a skeleton while loading, an inline retry on a failed load;
 *   - absent while no channel exists (the alerts group says where one is
 *     added), so it never shows a matrix without columns;
 *   - the globally-disabled hint reads as a full sentence;
 *   - a switch without a stored row shows the server's default.
 */

type AuthState = { isAuthenticated: boolean; isLoading: boolean };
type QueryState = {
  data: unknown;
  isLoading: boolean;
  isError: boolean;
};

let authState: AuthState = { isAuthenticated: true, isLoading: false };
let queryState: QueryState = {
  data: undefined,
  isLoading: false,
  isError: false,
};

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => authState,
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ ...queryState, refetch: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
  useQueryClient: () => ({
    cancelQueries: vi.fn(),
    getQueryData: vi.fn(),
    setQueryData: vi.fn(),
    invalidateQueries: vi.fn(),
  }),
}));

import {
  CARD_OWNED_EVENTS,
  groupMatrixKinds,
  NotificationMatrix,
} from "../notification-matrix";

function render() {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <NotificationMatrix isAuthenticated={authState.isAuthenticated} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  authState = { isAuthenticated: true, isLoading: false };
  queryState = { data: undefined, isLoading: false, isError: false };
});

describe("<NotificationMatrix>", () => {
  it("renders a skeleton while loading, not a lone spinner", () => {
    queryState.isLoading = true;
    const html = render();
    expect(html).toContain('data-slot="notifications-loading"');
    expect(html).not.toContain("animate-spin");
  });

  it("renders an inline retry on load failure", () => {
    queryState.isError = true;
    const html = render();
    expect(html).toContain('id="per-channel"');
    expect(html).toContain("Notification preferences could not be loaded.");
  });

  it("renders nothing while no channel exists", () => {
    queryState.data = { channels: [], preferences: [], eventTypes: [] };
    expect(render()).not.toContain('id="per-channel"');
  });

  it("carries the #per-channel anchor the old address forwards to", () => {
    queryState.data = {
      channels: [
        {
          id: "c1",
          type: "telegram",
          label: "Telegram",
          enabled: true,
          globallyEnabled: true,
        },
      ],
      preferences: [],
      eventTypes: ["MEDICATION_REMINDER"],
    };
    const html = render();
    expect(html).toContain('id="per-channel"');
    expect(html).toContain('data-slot="notifications-kinds"');
  });

  it("the globally-disabled hint is a full sentence, not the bare tag", () => {
    queryState.data = {
      channels: [
        {
          id: "c1",
          type: "telegram",
          label: "Telegram",
          enabled: true,
          globallyEnabled: true,
        },
        {
          id: "c2",
          type: "ntfy",
          label: "ntfy",
          enabled: true,
          globallyEnabled: false,
        },
      ],
      preferences: [],
      eventTypes: ["MEDICATION_REMINDER"],
    };
    const html = render();
    expect(html).toContain("won’t receive notifications");
  });

  it("a switch without a stored row shows the server's default for this account", () => {
    // The mood reminder is delivered when the reminder card is on, with no
    // per-channel row. The constant table says OFF for it, so a matrix that
    // read the table showed the switch off while the reminder kept arriving.
    // The page renders what the server resolved, row-less events included.
    queryState.data = {
      channels: [
        {
          id: "c1",
          type: "TELEGRAM",
          label: "Telegram",
          enabled: true,
          globallyEnabled: true,
        },
      ],
      preferences: [],
      eventTypes: ["MOOD_REMINDER", "DAILY_BRIEFING"],
      eventDefaults: { MOOD_REMINDER: true, DAILY_BRIEFING: false },
    };
    const html = render();
    const state = (label: string) =>
      new RegExp(
        `aria-label="${label} - Telegram"[^>]*data-state="(checked|unchecked)"|data-state="(checked|unchecked)"[^>]*aria-label="${label} - Telegram"`,
      ).exec(html);
    const mood = state("Mood reminder");
    const briefing = state("Daily briefing");
    expect(mood, "mood switch rendered").not.toBeNull();
    expect(mood?.[1] ?? mood?.[2]).toBe("checked");
    expect(briefing?.[1] ?? briefing?.[2]).toBe("unchecked");
  });

  it("a stored row still wins over the default", () => {
    queryState.data = {
      channels: [
        {
          id: "c1",
          type: "TELEGRAM",
          label: "Telegram",
          enabled: true,
          globallyEnabled: true,
        },
      ],
      preferences: [
        { channelId: "c1", eventType: "MOOD_REMINDER", enabled: false },
      ],
      eventTypes: ["MOOD_REMINDER"],
      eventDefaults: { MOOD_REMINDER: true },
    };
    const html = render();
    expect(html).toMatch(
      /aria-label="Mood reminder - Telegram"[^>]*data-state="unchecked"|data-state="unchecked"[^>]*aria-label="Mood reminder - Telegram"/,
    );
  });

  it("leaves out the kinds an alert card owns and sorts the rest under two headings", () => {
    const groups = groupMatrixKinds([
      "MEDICATION_REMINDER",
      "SECURITY_ALERT",
      "SYNC_STALLED",
      "MEASUREMENT_ANOMALY",
      "BACKUP_HEALTH",
      "CYCLE_PERIOD_SOON",
    ]);
    expect(groups.map((g) => [g.key, g.eventTypes])).toEqual([
      ["reminders", ["MEDICATION_REMINDER", "CYCLE_PERIOD_SOON"]],
      ["alerts", ["BACKUP_HEALTH"]],
    ]);
    const shown = groups.flatMap((g) => g.eventTypes);
    for (const owned of CARD_OWNED_EVENTS) expect(shown).not.toContain(owned);
  });
});
