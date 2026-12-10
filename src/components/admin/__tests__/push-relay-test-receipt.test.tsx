/**
 * The relay card's test push lines: per device when the relay took the push
 * and whether the device has reported opening it, read back from the
 * ledger, and the card keeps asking only while a receipt is still due.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import enMessages from "../../../../messages/en.json";
import { I18nProvider } from "@/lib/i18n/context";
import type { PushRelayLastTest } from "../use-push-relay";

const state = vi.hoisted(() => ({
  last: null as PushRelayLastTest | null,
  sent: undefined as unknown,
}));

vi.mock("../use-push-relay", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../use-push-relay")>()),
  usePushRelayLastTest: () => ({ data: state.last }),
  useSendPushRelayTest: () => ({
    mutate: vi.fn(),
    isPending: false,
    data: state.sent,
  }),
  useRotatePushRelayKey: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { PushRelayTools } from "../push-relay-tools";
import { receiptPollInterval } from "../use-push-relay";

function render() {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en" initialMessages={enMessages}>
      <PushRelayTools offered registered learnMore={null} />
    </I18nProvider>,
  );
}

const SENT_AT = "2026-12-10T10:00:00.000Z";

describe("relay test push receipt", () => {
  it("shows delivered at the relay and opened on the device", () => {
    state.sent = undefined;
    state.last = {
      sentAt: SENT_AT,
      results: [
        {
          deviceId: "d1",
          model: "iPhone16,1",
          delivery: "accepted",
          acceptedAt: "2026-12-10T10:00:01.000Z",
          openedAt: "2026-12-10T10:01:30.000Z",
        },
        {
          deviceId: "d2",
          model: "iPad14,1",
          delivery: "accepted",
          acceptedAt: "2026-12-10T10:00:01.000Z",
          openedAt: null,
        },
      ],
    };
    const html = render();
    expect(html).toContain("iPhone16,1: delivered at the relay");
    expect(html).toContain("opened on the device");
    expect(html).toContain("iPad14,1: delivered at the relay");
    expect(html).toContain("not opened on the device yet");
    expect(html.match(/data-opened="true"/g)).toHaveLength(1);
    expect(html.match(/data-opened="false"/g)).toHaveLength(1);
  });

  it("shows the relay's answer for a push it did not take", () => {
    state.last = {
      sentAt: SENT_AT,
      results: [
        {
          deviceId: "d1",
          model: "iPhone16,1",
          delivery: "pending",
          acceptedAt: null,
          openedAt: null,
        },
      ],
    };
    state.sent = {
      outcome: "waiting",
      results: [
        {
          deviceId: "d1",
          model: "iPhone16,1",
          relayStatus: 0,
          relayResult: "relay_signature_invalid",
          relayReason: null,
          delivery: "pending",
        },
      ],
    };
    const html = render();
    expect(html).toContain("iPhone16,1: relay answered nothing signed");
    expect(html).not.toContain("opened on the device");
  });

  it("asks again only while a receipt is due and the test is recent", () => {
    const now = Date.parse(SENT_AT) + 60_000;
    const waiting: PushRelayLastTest = {
      sentAt: SENT_AT,
      results: [
        {
          deviceId: "d1",
          model: null,
          delivery: "accepted",
          acceptedAt: SENT_AT,
          openedAt: null,
        },
      ],
    };
    expect(receiptPollInterval(waiting, now)).toBe(10_000);
    expect(receiptPollInterval(waiting, now + 31 * 60_000)).toBe(false);
    expect(
      receiptPollInterval(
        {
          ...waiting,
          results: [{ ...waiting.results[0], openedAt: SENT_AT }],
        },
        now,
      ),
    ).toBe(false);
    expect(receiptPollInterval(null, now)).toBe(false);
  });
});
