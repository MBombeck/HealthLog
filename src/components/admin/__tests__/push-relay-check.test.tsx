/**
 * What the relay itself says, on the relay card: the reason of a state the
 * admin can read and the relay's notice in view (`PushRelayAlerts`), and the
 * hourly status check with this instance's bindings at the relay among the
 * delivery details (`PushRelayCheckLine`).
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import deMessages from "../../../../messages/de.json";
import { I18nProvider } from "@/lib/i18n/context";
import { PushRelayAlerts, PushRelayCheckLine } from "../push-relay-check";
import type { AdminPushRelayStatus } from "../use-push-relay";

const BASE = {
  offered: true,
  instanceId: "6f1c2a4e-1b9d-4c3e-8a7f-000000000001",
  state: "ok",
  reason: null,
  notice: null,
  relayCheck: null,
} as unknown as AdminPushRelayStatus;

function render(
  status: Partial<AdminPushRelayStatus>,
  locale: "en" | "de" = "en",
) {
  return renderToStaticMarkup(
    <I18nProvider
      initialLocale={locale}
      initialMessages={locale === "de" ? deMessages : undefined}
    >
      <PushRelayAlerts status={{ ...BASE, ...status }} />
      <PushRelayCheckLine status={{ ...BASE, ...status }} />
    </I18nProvider>,
  );
}

describe("<PushRelayAlerts> and <PushRelayCheckLine>", () => {
  it("says the relay refuses this server's signature", () => {
    const html = render({ state: "degraded", reason: "bad_signature" });
    expect(html).toContain("does not accept this server&#x27;s signature");
    expect(
      render({ state: "degraded", reason: "bad_signature" }, "de"),
    ).toContain("nimmt die Signatur dieses Servers nicht an");
  });

  it("names what the relay reports about itself", () => {
    expect(
      render({ state: "degraded", reason: "relay_maintenance" }),
    ).toContain("The relay is in maintenance;");
    // The pause the relay announces in answer to a push is that maintenance.
    expect(render({ state: "degraded", reason: "maintenance" })).toContain(
      "The relay is in maintenance;",
    );
    for (const reason of [
      "apns_unavailable",
      "overloaded",
      "storage_unavailable",
    ]) {
      expect(render({ state: "degraded", reason }), reason).toContain(
        "The relay reports a disruption;",
      );
    }
    // A reason without words of its own stays with the state badge.
    expect(render({ state: "degraded", reason: "paused" })).toBe("");
    // An ok state shows no reason line.
    expect(render({ state: "ok", reason: "bad_signature" })).toBe("");
  });

  it("points at the update when this server is too old for the relay", () => {
    expect(render({ state: "down", reason: "min_server_version" })).toContain(
      "A new version is available",
    );
  });

  it("shows the relay's notice with its level", () => {
    expect(
      render({ notice: { id: "planned_maintenance", level: "planned" } }),
    ).toContain("Notice from the relay (planned): planned_maintenance");
  });

  it("shows the last status check and the bindings at the relay", () => {
    const html = render({
      relayCheck: {
        checkedAt: "2026-11-22T12:00:00.000Z",
        answeredAt: "2026-11-22T12:00:00.000Z",
        state: "ok",
        devices: { active: 3, provisional: 1, limit: 50 },
      },
    });
    expect(html).toContain("running normally");
    expect(html).toContain(
      "At the relay: 3 active and 1 new bindings, limit 50.",
    );
    expect(
      render({
        relayCheck: {
          checkedAt: "2026-11-22T12:00:00.000Z",
          answeredAt: null,
          state: null,
          devices: null,
        },
      }),
    ).toContain("no answer yet");
  });

  it("stays hidden for an instance that is not registered", () => {
    expect(
      render({
        instanceId: null,
        state: "degraded",
        reason: "bad_signature",
      }),
    ).toBe("");
  });
});
