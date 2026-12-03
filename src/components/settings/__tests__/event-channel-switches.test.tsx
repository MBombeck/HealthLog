import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";

/**
 * A card's channel switches (`EventChannelSwitches`) with exactly one
 * channel. The card's own switch answers for that channel only while the
 * channel delivers the kind: a stored "off" on the one channel has to show,
 * or the card reads on while nothing arrives.
 */

type QueryState = { data: unknown; isSuccess: boolean };

let queryState: QueryState = { data: undefined, isSuccess: false };
const mutate = vi.fn();

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ ...queryState, isError: false, refetch: vi.fn() }),
  useMutation: () => ({ mutate, isPending: false }),
  useQueryClient: () => ({
    cancelQueries: vi.fn(),
    getQueryData: vi.fn(),
    setQueryData: vi.fn(),
    invalidateQueries: vi.fn(),
  }),
}));

const switchRows: Array<{
  "aria-label"?: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}> = [];

vi.mock("@/components/ui/switch-row", () => ({
  SwitchRow: (props: (typeof switchRows)[number]) => {
    switchRows.push(props);
    return (
      <span
        role="switch"
        aria-checked={props.checked}
        aria-label={props["aria-label"]}
        data-state={props.checked ? "checked" : "unchecked"}
      />
    );
  },
}));

import { EventChannelSwitches } from "../notification-channel-prefs";

const telegram = {
  id: "c1",
  type: "TELEGRAM",
  label: "Telegram",
  enabled: true,
  globallyEnabled: true,
};

function render(eventType = "MEDICATION_LOW_STOCK", cardWritesRows = false) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <EventChannelSwitches
        eventType={eventType}
        isAuthenticated
        cardWritesRows={cardWritesRows}
      />
    </I18nProvider>,
  );
}

function payload(
  preferences: Array<{
    channelId: string;
    eventType: string;
    enabled: boolean;
  }>,
  channels = [telegram],
) {
  return {
    channels,
    preferences,
    eventTypes: ["MEDICATION_LOW_STOCK", "MOOD_REMINDER", "SECURITY_ALERT"],
    eventDefaults: {
      MEDICATION_LOW_STOCK: true,
      MOOD_REMINDER: false,
      SECURITY_ALERT: true,
    },
  };
}

beforeEach(() => {
  mutate.mockReset();
  switchRows.length = 0;
  queryState = { data: undefined, isSuccess: false };
});

describe("<EventChannelSwitches> with one channel", () => {
  it("shows nothing while the one channel delivers the kind", () => {
    queryState = { data: payload([]), isSuccess: true };
    expect(render()).toBe("");
  });

  it("shows nothing for a no-row default that reads off (the mood reminder follows its card)", () => {
    queryState = { data: payload([]), isSuccess: true };
    expect(render("MOOD_REMINDER")).toBe("");
  });

  it("a previously saved channel-off shows off, and turning it on writes delivery back on", () => {
    queryState = {
      data: payload([
        { channelId: "c1", eventType: "MEDICATION_LOW_STOCK", enabled: false },
      ]),
      isSuccess: true,
    };
    const html = render();
    expect(html).toContain('aria-label="Medication stock low - Telegram"');
    expect(html).toContain('data-state="unchecked"');

    const row = switchRows.at(-1);
    expect(row?.disabled).toBe(false);
    row?.onCheckedChange(true);
    expect(mutate).toHaveBeenCalledWith({
      channelId: "c1",
      eventType: "MEDICATION_LOW_STOCK",
      enabled: true,
    });
  });

  it("a channel switched off as a whole shows, so the card does not claim delivery", () => {
    queryState = {
      data: payload([], [{ ...telegram, enabled: false }]),
      isSuccess: true,
    };
    const html = render();
    expect(html).toContain('data-state="unchecked"');
  });

  it("the one remaining channel of two, the other off for the server, counts as one", () => {
    queryState = {
      data: payload(
        [
          {
            channelId: "c1",
            eventType: "MEDICATION_LOW_STOCK",
            enabled: false,
          },
        ],
        [
          telegram,
          { ...telegram, id: "c2", label: "ntfy", globallyEnabled: false },
        ],
      ),
      isSuccess: true,
    };
    const html = render();
    expect(html).toContain('aria-label="Medication stock low - Telegram"');
    expect(html).not.toContain("ntfy");
  });

  it("stays quiet on a card whose own switch writes the rows", () => {
    queryState = {
      data: payload([
        { channelId: "c1", eventType: "SECURITY_ALERT", enabled: false },
      ]),
      isSuccess: true,
    };
    expect(render("SECURITY_ALERT", true)).toBe("");
  });
});
