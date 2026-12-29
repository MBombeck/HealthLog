import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";

/**
 * The per-channel group of Settings > Notifications (`#per-channel`), once
 * the `/notifications` page:
 *   - a skeleton while loading, nothing on a failed load (the page's one
 *     line says it);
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
  ALERT_ROW_EVENTS,
  CARD_SWITCH_EVENTS,
} from "../notification-channel-prefs";
import { groupMatrixKinds, NotificationMatrix } from "../notification-matrix";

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

  it("stays quiet on a failed load: the page says it once at its head", () => {
    queryState.isError = true;
    const html = render();
    expect(html).not.toContain('id="per-channel"');
    expect(html).not.toContain("Notification preferences could not be loaded.");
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

  it("shows a switch only where the channel can carry the kind", () => {
    const channel = (type: string, label: string) => ({
      id: type,
      type,
      label,
      enabled: true,
      globallyEnabled: true,
    });
    const labels = () =>
      [...render().matchAll(/aria-label="(Confirm doses[^"]*)"/g)].map(
        ([, label]) => label,
      );
    queryState.data = {
      channels: [channel("APNS", "Apple Push"), channel("NTFY", "ntfy")],
      preferences: [],
      eventTypes: ["MEDICATION_INTAKE_RECORDED", "MEDICATION_REMINDER"],
    };
    expect(labels()).toHaveLength(1);
    expect(labels()[0]).toContain("Apple Push");

    // Without an iPhone there is nothing to switch, so the row goes.
    queryState.data = {
      channels: [channel("NTFY", "ntfy")],
      preferences: [],
      eventTypes: ["MEDICATION_INTAKE_RECORDED", "MEDICATION_REMINDER"],
    };
    expect(render()).not.toContain(
      'data-event-type="MEDICATION_INTAKE_RECORDED"',
    );
    expect(render()).toContain('data-event-type="MEDICATION_REMINDER"');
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
      eventTypes: ["MEDICATION_REMINDER", "DAILY_BRIEFING"],
      eventDefaults: { MEDICATION_REMINDER: true, DAILY_BRIEFING: false },
    };
    const html = render();
    const state = (label: string) =>
      new RegExp(
        `aria-label="${label} - Telegram"[^>]*data-state="(checked|unchecked)"|data-state="(checked|unchecked)"[^>]*aria-label="${label} - Telegram"`,
      ).exec(html);
    const mood = state("Medication reminder");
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
        { channelId: "c1", eventType: "MEDICATION_REMINDER", enabled: false },
      ],
      eventTypes: ["MEDICATION_REMINDER"],
      eventDefaults: { MEDICATION_REMINDER: true },
    };
    const html = render();
    expect(html).toMatch(
      /aria-label="Medication reminder - Telegram"[^>]*data-state="unchecked"|data-state="unchecked"[^>]*aria-label="Medication reminder - Telegram"/,
    );
  });

  const EVERY_KIND = [
    "MEDICATION_REMINDER",
    "MOOD_REMINDER",
    "COACH_NUDGE",
    "MEDICATION_LOW_STOCK",
    "MEASUREMENT_REMINDER",
    "SECURITY_ALERT",
    "SYNC_STALLED",
    "MEASUREMENT_ANOMALY",
    "BACKUP_HEALTH",
    "CYCLE_PERIOD_SOON",
  ];

  it("lists every kind, also the ones with a card above, under two headings", () => {
    const groups = groupMatrixKinds(EVERY_KIND);
    expect(groups.map((g) => [g.key, g.eventTypes])).toEqual([
      [
        "reminders",
        [
          "MEDICATION_REMINDER",
          "MOOD_REMINDER",
          "COACH_NUDGE",
          "MEDICATION_LOW_STOCK",
          "MEASUREMENT_REMINDER",
          "CYCLE_PERIOD_SOON",
        ],
      ],
      [
        "alerts",
        [
          "SECURITY_ALERT",
          "SYNC_STALLED",
          "MEASUREMENT_ANOMALY",
          "BACKUP_HEALTH",
        ],
      ],
    ]);
    // Channel choice has one home: nothing the account is offered is missing.
    expect(groups.flatMap((g) => g.eventTypes).sort()).toEqual(
      [...EVERY_KIND].sort(),
    );
  });

  it("one channel: leaves out the alert kinds and the card-switch kinds, whose own switch is that channel's switch", () => {
    const shown = groupMatrixKinds(EVERY_KIND, true).flatMap(
      (g) => g.eventTypes,
    );
    for (const kind of ALERT_ROW_EVENTS) expect(shown).not.toContain(kind);
    for (const kind of CARD_SWITCH_EVENTS) expect(shown).not.toContain(kind);
    expect(shown.sort()).toEqual(
      EVERY_KIND.filter(
        (k) => !ALERT_ROW_EVENTS.includes(k) && !CARD_SWITCH_EVENTS.includes(k),
      ).sort(),
    );
  });

  it("one channel: a kind without a card saved off on it shows off", () => {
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
        { channelId: "c1", eventType: "MEDICATION_REMINDER", enabled: false },
      ],
      eventTypes: ["MEDICATION_REMINDER", "MEDICATION_LOW_STOCK"],
      eventDefaults: { MEDICATION_REMINDER: true, MEDICATION_LOW_STOCK: true },
    };
    const html = render();
    expect(html).toMatch(
      /aria-label="Medication reminder - Telegram"[^>]*data-state="unchecked"|data-state="unchecked"[^>]*aria-label="Medication reminder - Telegram"/,
    );
    expect(html).not.toContain("Medication stock low - Telegram");
  });

  it("one channel: checkup, appointment and series-expiry reminders keep their switch in the group", () => {
    // MEASUREMENT_REMINDER carries checkup reminders, appointment reminders
    // and treatment-series expiry; only the checkups have switches of their
    // own, and those are per reminder, not per channel. The group's row is
    // the only way to switch the kind on the one channel, so it stays.
    expect(CARD_SWITCH_EVENTS).not.toContain("MEASUREMENT_REMINDER");
    expect(
      groupMatrixKinds(EVERY_KIND, true).flatMap((g) => g.eventTypes),
    ).toContain("MEASUREMENT_REMINDER");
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
        { channelId: "c1", eventType: "MEASUREMENT_REMINDER", enabled: false },
      ],
      eventTypes: ["MEASUREMENT_REMINDER"],
      eventDefaults: { MEASUREMENT_REMINDER: true },
    };
    expect(render()).toMatch(
      /aria-label="Check-up reminder - Telegram"[^>]*data-state="unchecked"|data-state="unchecked"[^>]*aria-label="Check-up reminder - Telegram"/,
    );
  });

  it("one channel: a plain list without a channel column", () => {
    queryState.data = {
      channels: [
        {
          id: "c1",
          type: "NTFY",
          label: "ntfy",
          enabled: true,
          globallyEnabled: true,
        },
      ],
      preferences: [],
      eventTypes: ["MEDICATION_REMINDER", "SYSTEM_ALERT"],
    };
    const html = render();
    expect(html).not.toContain("<table");
    expect(html).not.toContain(">ntfy<");
    expect(html).toContain('aria-label="Medication reminder - ntfy"');
  });
});
