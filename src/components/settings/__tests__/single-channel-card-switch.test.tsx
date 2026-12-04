/**
 * With a single delivery channel, a reminder kind with a switch of its own on
 * a card has exactly one switch on Settings > Notifications, and that switch
 * says whether anything arrives:
 *
 *   - the per-channel group leaves the kind out (`groupMatrixKinds`), so the
 *     card's switch is the only one;
 *   - the card's switch reads off while the channel's row for the kind is
 *     saved off, and its dependent rows hide with it;
 *   - with several channels the per-channel group shows the kind, and the
 *     card's switch reads the card's own setting.
 *
 * Without the card reading the channel row, turning the kind off in the
 * per-channel group (or a row saved off before 1.50) left the card "on"
 * while nothing was delivered.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { readSource } from "@/__tests__/helpers/source-files";
import { I18nProvider } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/settings/notifications",
  useSearchParams: () => new URLSearchParams(""),
}));

import { CARD_SWITCH_EVENTS } from "../notification-channel-prefs";
import { MoodReminderRows } from "../mood-reminder-card";

const channel = (id: string, label: string) => ({
  id,
  type: "TELEGRAM",
  label,
  enabled: true,
  globallyEnabled: true,
});

function render(preferences: unknown) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: 0, staleTime: Infinity } },
  });
  client.setQueryData(queryKeys.userProfile(), { moodReminderEnabled: true });
  client.setQueryData(queryKeys.authNotificationPrefs(), {
    mood: { reminderHour: 21 },
  });
  client.setQueryData(queryKeys.notificationsPreferences(), preferences);
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <MoodReminderRows isAuthenticated={true} />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const switchState = (html: string) =>
  /aria-label="Toggle daily mood reminder"[^>]*data-state="(checked|unchecked)"|data-state="(checked|unchecked)"[^>]*aria-label="Toggle daily mood reminder"/.exec(
    html,
  );

describe("card switch with a single channel", () => {
  it("reads off while the channel's row for the kind is saved off", () => {
    const html = render({
      channels: [channel("c1", "Telegram")],
      preferences: [
        { channelId: "c1", eventType: "MOOD_REMINDER", enabled: false },
      ],
      eventTypes: ["MOOD_REMINDER"],
      eventDefaults: { MOOD_REMINDER: true },
    });
    const m = switchState(html);
    expect(m, "mood switch rendered").not.toBeNull();
    expect(m?.[1] ?? m?.[2]).toBe("unchecked");
    expect(html).not.toContain('id="mood-reminder-hour"');
  });

  it("reads the card's own setting while the channel delivers", () => {
    const html = render({
      channels: [channel("c1", "Telegram")],
      preferences: [],
      eventTypes: ["MOOD_REMINDER"],
      eventDefaults: { MOOD_REMINDER: true },
    });
    const m = switchState(html);
    expect(m?.[1] ?? m?.[2]).toBe("checked");
    expect(html).toContain('id="mood-reminder-hour"');
  });

  it("several channels: the per-channel group answers, the card keeps its own setting", () => {
    const html = render({
      channels: [channel("c1", "Telegram"), channel("c2", "ntfy")],
      preferences: [
        { channelId: "c1", eventType: "MOOD_REMINDER", enabled: false },
      ],
      eventTypes: ["MOOD_REMINDER"],
      eventDefaults: { MOOD_REMINDER: true },
    });
    const m = switchState(html);
    expect(m?.[1] ?? m?.[2]).toBe("checked");
  });

  it("every card-switch kind is read by its card, and only those", () => {
    const owners: Record<string, string> = {
      MOOD_REMINDER: "src/components/settings/mood-reminder-card.tsx",
      MEDICATION_LOW_STOCK: "src/components/settings/low-stock-card.tsx",
      COACH_NUDGE: "src/components/settings/coach-nudge-card.tsx",
      MEASUREMENT_REMINDER:
        "src/components/measurement-reminders/vorsorge-settings.tsx",
    };
    expect([...CARD_SWITCH_EVENTS].sort()).toEqual(Object.keys(owners).sort());
    for (const [kind, file] of Object.entries(owners)) {
      // Throws when the card no longer reads its kind's single channel, shows
      // the switch from it, or routes the switch through it.
      readSource(file, [
        new RegExp(`useSingleChannelDelivery\\(\\s*"${kind}"`),
        "!delivery.silent",
        "delivery.change(",
      ]);
    }
  });
});
