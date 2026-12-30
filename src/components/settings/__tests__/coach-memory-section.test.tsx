/**
 * v1.11.2 — Settings → AI "What the Coach remembers" panel contract.
 *
 * Project convention is SSR-only tests (no `@testing-library/react`;
 * the Vitest environment is `node`). We pre-seed the `coachFacts`
 * query in a real `QueryClient` so `useQuery` resolves synchronously
 * during the `renderToStaticMarkup` pass, then assert the rendered
 * shape: facts grouped + labelled by category, the empty state, and
 * the per-fact + bulk "forget" controls that drive the DELETE
 * mutations.
 *
 * The mutation wiring itself (DELETE `/facts/{id}` and DELETE `/facts`
 * → `queryKeys.coachFacts()` invalidation + toast) is pinned by the
 * route-shape contract in the component plus the typecheck gate; this
 * suite guards the render contract.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { CoachMemorySection } from "../coach-memory-section";

// The row menus render open, so static markup shows what they offer.
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  DropdownMenuItem: ({
    children,
    onSelect: _onSelect,
    variant: _variant,
    ...props
  }: {
    children: ReactNode;
    onSelect?: () => void;
    variant?: string;
  }) => <div {...props}>{children}</div>,
}));

interface SeedFact {
  id: string;
  category:
    | "preference"
    | "condition"
    | "goal"
    | "constraint"
    | "context"
    | "medication";
  text: string;
  confidence: number;
  createdAt: string;
  source?: "user" | "coach" | "extracted" | "pattern";
}

const NOW = "2026-06-04T12:00:00.000Z";

function buildFacts(): SeedFact[] {
  return [
    {
      id: "fact-goal-1",
      category: "goal",
      text: "Wants to reach 80 kg by autumn",
      confidence: 0.9,
      createdAt: NOW,
    },
    {
      id: "fact-pref-1",
      category: "preference",
      text: "Prefers morning workouts",
      confidence: 0.8,
      createdAt: NOW,
    },
    {
      id: "fact-cond-1",
      category: "condition",
      text: "Takes ramipril for blood pressure",
      confidence: 0.95,
      createdAt: NOW,
    },
  ];
}

beforeEach(() => {
  // The component never fetches when the query is pre-seeded fresh, but
  // stub fetch so any background refetch can't escape to the network.
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ data: { facts: [] } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function render(facts: SeedFact[] | "skip"): string {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: 0, staleTime: Infinity, gcTime: Infinity },
    },
  });
  if (facts !== "skip") {
    client.setQueryData(queryKeys.coachFacts(), facts);
  }
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <CoachMemorySection isAuthenticated />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("Settings — CoachMemorySection", () => {
  it("names each fact's category in its meta line, in the canonical order", () => {
    const html = render(buildFacts());
    const at = ["Goals", "Preferences", "Conditions"].map((w) =>
      html.indexOf(`${w},`),
    );
    expect(at.every((x) => x > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // One list: no subheading per category.
    expect(html).not.toContain("<h3");
    expect(html.match(/<ul/g)).toHaveLength(1);
  });

  it("renders a per-fact forget control and the bulk forget-all action", () => {
    const html = render(buildFacts());
    // The per-row control is the row menu's confirmed entry.
    expect(html).toContain('data-testid="settings-coach-memory-revoke"');
    expect(html).toContain('data-testid="settings-coach-memory-forget-all"');
    // One forget button per fact (3 seeded).
    const forgetButtons = html.match(
      /data-testid="settings-coach-memory-revoke"/g,
    );
    expect(forgetButtons).toHaveLength(3);
  });

  it("renders no card when there are no facts", () => {
    expect(render([])).toBe("");
  });

  it("shows the rolling-summary note beside the facts", () => {
    // It has no per-row control: deleting a conversation removes its summary.
    expect(render(buildFacts())).toContain("Conversation summaries go with");
  });

  it("says where each fact came from, and offers to edit it", () => {
    const html = render([
      { ...buildFacts()[0], source: "user" },
      { ...buildFacts()[1], source: "coach" },
      { ...buildFacts()[2], source: "extracted" },
      {
        id: "fact-med-1",
        category: "medication",
        text: "Takes ramipril in the morning",
        confidence: 1,
        createdAt: NOW,
        source: "user",
      },
    ]);
    expect(
      html.match(/data-slot="settings-coach-memory-source"/g),
    ).toHaveLength(4);
    expect(html).toContain("from you");
    expect(html).toContain("from the Coach");
    expect(html.match(/data-slot="settings-coach-memory-edit"/g)).toHaveLength(
      4,
    );
    expect(html).toContain("Medications");
    // The quick settings land here.
    expect(html).toMatch(/<section[^>]*id="coach-memory"/);
  });
});
