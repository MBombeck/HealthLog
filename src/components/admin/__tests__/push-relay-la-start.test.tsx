/**
 * The relay card's one line when a medication has Live Activity on and the
 * server cannot start it on one of the admin's iPhones: the state is the
 * diagnostic's `liveActivityStart`, shown as one sentence, and nothing when
 * it is `ready`, null, or the relay is not offered. A server with its own
 * APNs key starts its Activities over the relay too, so it asks as well.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import deMessages from "../../../../messages/de.json";
import { I18nProvider } from "@/lib/i18n/context";
import type { AdminPushRelayStatus } from "../use-push-relay";

const diag = vi.hoisted(() => ({
  devices: [] as Array<{ liveActivityStart: string | null }>,
  enabledSeen: [] as boolean[],
}));

vi.mock("../use-push-relay", () => ({
  useAdminDiagnosticDevices: ({ enabled }: { enabled: boolean }) => {
    diag.enabledSeen.push(enabled);
    return { data: { devices: diag.devices } };
  },
}));

import { LiveActivityStartLine } from "../push-relay-check";

const BASE = {
  offered: true,
  ownApnsKey: false,
} as unknown as AdminPushRelayStatus;

function render(
  devices: Array<{ liveActivityStart: string | null }>,
  status: Partial<AdminPushRelayStatus> = {},
  locale: "en" | "de" = "en",
) {
  diag.devices = devices;
  return renderToStaticMarkup(
    <I18nProvider
      initialLocale={locale}
      initialMessages={locale === "de" ? deMessages : undefined}
    >
      <LiveActivityStartLine status={{ ...BASE, ...status }} />
    </I18nProvider>,
  );
}

describe("<LiveActivityStartLine>", () => {
  it("names the operator switch", () => {
    const html = render([{ liveActivityStart: "switch_off" }]);
    expect(html).toContain('data-slot="push-relay-la-start"');
    expect(html).toContain("PUSH_RELAY_LIVE_ACTIVITY is off");
  });

  it("names the first device that is held up", () => {
    const html = render([
      { liveActivityStart: "ready" },
      { liveActivityStart: null },
      { liveActivityStart: "no_start_token" },
    ]);
    expect(html).toContain("no start token");
  });

  it("says it in German too", () => {
    const html = render([{ liveActivityStart: "no_consent" }], {}, "de");
    expect(html).toContain("nicht erlaubt");
  });

  it("shows nothing when every device is ready or the question does not arise", () => {
    expect(
      render([{ liveActivityStart: "ready" }, { liveActivityStart: null }]),
    ).toBe("");
  });

  it("asks on a server with its own APNs key, whose Activities start over the relay", () => {
    diag.enabledSeen = [];
    const html = render([{ liveActivityStart: "binding_provisional" }], {
      ownApnsKey: true,
    });
    expect(html).toContain("has not confirmed this iPhone");
    expect(diag.enabledSeen).toEqual([true]);
  });

  it("names an iPhone nobody has used for two weeks", () => {
    expect(render([{ liveActivityStart: "device_idle" }])).toContain(
      "not been used for two weeks",
    );
  });

  it("does not ask while the relay is not offered", () => {
    diag.enabledSeen = [];
    expect(
      render([{ liveActivityStart: "switch_off" }], { offered: false }),
    ).toBe("");
    expect(diag.enabledSeen).toEqual([false]);
  });
});
