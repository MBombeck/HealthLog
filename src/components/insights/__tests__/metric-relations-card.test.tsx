/**
 * The relations a metric page shows, and who is never asked for them.
 *
 * The scan behind them reads the whole record, so its route admits the owner
 * and somebody who manages all of it. Everybody else must see nothing and
 * cause no request, or a page they may open would answer with a refusal.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "@/lib/i18n/context";
import type { DiscoveredCorrelation } from "@/lib/queries/use-correlation-discovery";
import { queryKeys } from "@/lib/query-keys";

const { caps } = vi.hoisted(() => ({
  caps: {
    current: {} as {
      inSharedRecord: boolean;
      level: string | null;
      sections: string[] | null;
    },
  },
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ isAuthenticated: true }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/insights/weight" }));
vi.mock("@/hooks/use-record-capabilities", () => ({
  useRecordCapabilities: () => caps.current,
}));

import { MetricRelationsCard } from "../metric-relations-card";

const OWN = { inSharedRecord: false, level: null, sections: null };

function pair(over: Partial<DiscoveredCorrelation>): DiscoveredCorrelation {
  return {
    behaviour: "ACTIVITY_STEPS",
    outcome: "WEIGHT",
    n: 60,
    r: -0.4,
    pValue: 0.001,
    qValue: 0.01,
    finding: "On days with more steps, weight tends to be lower.",
    lagDays: 1,
    ...over,
  };
}

function render(channels: string[], discovered?: DiscoveredCorrelation[]) {
  const client = new QueryClient();
  if (discovered) {
    client.setQueryData(queryKeys.insightsCorrelations(), {
      discovered,
      pairsTested: 400,
      fdrQ: 0.1,
      minPairs: 20,
    });
  }
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <MetricRelationsCard channels={channels} />
      </I18nProvider>
    </QueryClientProvider>,
  );
  return { html };
}

beforeEach(() => {
  caps.current = OWN;
});

describe("<MetricRelationsCard>", () => {
  // The card's frame loads on demand; every case below reads the loaded one.
  beforeAll(async () => {
    caps.current = OWN;
    await vi.waitFor(() =>
      expect(render(["WEIGHT"], [pair({})]).html).toContain(
        'data-slot="metric-relations"',
      ),
    );
  });

  it("shows a pair on the page of either of its two values, in the server's words", () => {
    for (const channel of ["WEIGHT", "ACTIVITY_STEPS"]) {
      const { html } = render([channel], [pair({})]);
      expect(html).toContain('data-slot="metric-relations"');
      expect(html).toContain("On days with more steps");
      expect(html.match(/Discovered relationships/g)).toHaveLength(1);
      // The method and the figures stand on the page the header leads to.
      expect(html).toContain('href="/insights/relations?from=');
      expect(html).toContain("60 days");
      expect(html).not.toMatch(/false-discovery|paired|q = /);
    }
  });

  it("lists three relations and the caution once", () => {
    const four = ["WEIGHT", "MOOD", "HRV_RMSSD", "SLEEP_DURATION"].map(
      (outcome) => pair({ outcome }),
    );
    const { html } = render(["ACTIVITY_STEPS"], four);
    expect(html.match(/data-slot="discovered-pair"/g)).toHaveLength(3);
    expect(html.match(/A pattern, not a cause/g)).toHaveLength(1);
  });

  it("renders nothing without a relation of its own, and nothing while loading", () => {
    expect(render(["RESTING_HEART_RATE"], [pair({})]).html).toBe("");
    expect(render(["WEIGHT"], []).html).toBe("");
    expect(render(["WEIGHT"]).html).toBe("");
  });

  it.each([
    ["a reader", { level: "read", sections: null }],
    ["a helper", { level: "write", sections: null }],
    ["a manager of some sections", { level: "manage", sections: ["labs"] }],
  ])("shows %s of a shared record nothing", (_who, grant) => {
    caps.current = { inSharedRecord: true, ...grant };
    expect(render(["WEIGHT"], [pair({})]).html).toBe("");
  });

  it("shows them to somebody who manages the whole record", () => {
    caps.current = { inSharedRecord: true, level: "manage", sections: null };
    expect(render(["WEIGHT"], [pair({})]).html).toContain("more steps");
  });
});

describe("the request", () => {
  /** What the card hands the read, seen at the read itself. */
  async function askedWith(channels: string[]) {
    vi.resetModules();
    const read = vi.fn((_enabled?: boolean) => ({ data: undefined }));
    vi.doMock("@/lib/queries/use-correlation-discovery", () => ({
      useCorrelationDiscovery: read,
    }));
    const { MetricRelationsCard: Card } =
      await import("../metric-relations-card");
    const { I18nProvider: Provider } = await import("@/lib/i18n/context");
    renderToStaticMarkup(
      <Provider initialLocale="en">
        <Card channels={channels} />
      </Provider>,
    );
    vi.doUnmock("@/lib/queries/use-correlation-discovery");
    return read.mock.calls[0]?.[0];
  }

  it("goes out for the owner of a value the scan pairs", async () => {
    expect(await askedWith(["WEIGHT"])).toBe(true);
    expect(await askedWith(["CUSTOM_METRIC:abc"])).toBe(true);
  });

  it("does not go out for a value the scan never pairs", async () => {
    expect(await askedWith(["BODY_FAT"])).toBe(false);
  });

  it("does not go out for somebody who may not read the whole record", async () => {
    caps.current = { inSharedRecord: true, level: "write", sections: null };
    expect(await askedWith(["WEIGHT"])).toBe(false);
    caps.current = {
      inSharedRecord: true,
      level: "manage",
      sections: ["vitals"],
    };
    expect(await askedWith(["WEIGHT"])).toBe(false);
  });
});
