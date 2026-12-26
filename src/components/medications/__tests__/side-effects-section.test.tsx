import type { ReactNode } from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import en from "../../../../messages/en.json";

const errorCardCapture = vi.hoisted(() => ({
  onRetry: undefined as (() => void) | undefined,
}));

type QueryErrorCardProps = {
  title?: ReactNode;
  description?: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
};

type QueryErrorCardModule = {
  QueryErrorCard: (props: QueryErrorCardProps) => ReactNode;
};

vi.mock("@/components/ui/query-error-card", async () => {
  // `vi.importActual` is required here so the wrapper can capture the retry
  // callback while preserving the shared card's real accessible markup/copy.
  const actual = await vi.importActual<QueryErrorCardModule>(
    "@/components/ui/query-error-card",
  );

  return {
    ...actual,
    QueryErrorCard: (props: QueryErrorCardProps) => {
      errorCardCapture.onRetry = props.onRetry;
      return actual.QueryErrorCard(props);
    },
  };
});

import { SideEffectsSection } from "@/components/medications/side-effects-section";
import { primeLocales } from "@/__tests__/helpers/prime-locales";
import type { MedicationSideEffectEntry } from "@/generated/prisma/enums";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import {
  resolveSideEffectTaxonomy,
  sideEffectEntryLabel,
} from "@/lib/medications/side-effects/resolve-taxonomy";

primeLocales("de");

/** What the server sends beside the rows, in the reader's language. */
function served(locale: "en" | "de" = "en", treatmentClass = "GLP1") {
  return resolveSideEffectTaxonomy(
    { treatmentClass, deliveryForm: "INJECTION" },
    getServerTranslator(locale).t,
  );
}

/**
 * v1.4.25 — SideEffectsSection SSR smoke tests.
 *
 * The project never installed `@testing-library/react`; the
 * convention is `renderToStaticMarkup` + assertions against the SSR
 * string, with react-query data seeded via `QueryClient.setQueryData()`
 * so the section's `useQuery` resolves synchronously. Interactive
 * branches (submit, delete, dialog open) are covered by the API-route
 * tests + the pure taxonomy tests; the surface tests here pin the
 * static-render contract:
 *
 *   1. Section heading + add-CTA render in both locales.
 *   2. Empty state copy when no rows are seeded.
 *   3. Recent-30-days timeline renders entries with category badge,
 *      entry label, severity label, and notes.
 *   4. Severity translation passes through the Likert ladder.
 *   5. Category badge translation uses the i18n category key, and only a
 *      GLP-1 medication, whose picker has the categories, shows it.
 */

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        // Synchronous resolution of seeded data is the test contract.
        staleTime: Number.POSITIVE_INFINITY,
        refetchOnMount: false,
        retryOnMount: false,
      },
    },
  });
}

function seedSideEffects(
  client: QueryClient,
  medId: string,
  rows: Array<{
    id: string;
    category: string;
    entry: MedicationSideEffectEntry;
    severity: number;
    occurredAt: string;
    notes: string | null;
  }>,
  locale: "en" | "de" = "en",
  treatmentClass = "GLP1",
) {
  client.setQueryData(queryKeys.medicationSideEffects(medId, locale), {
    pages: [
      {
        items: rows.map((row) => ({
          ...row,
          entryLabel: sideEffectEntryLabel(
            row.entry,
            getServerTranslator(locale).t,
          ),
          notesUnreadable: row.id === "se-unreadable",
        })),
        taxonomy: served(locale, treatmentClass),
        from: "2026-01-01T00:00:00.000Z",
      },
    ],
    pageParams: [null],
  });
}

function render(
  node: React.ReactNode,
  client: QueryClient,
  locale: "en" | "de" = "en",
) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </I18nProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  errorCardCapture.onRetry = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function emptySideEffectsResponse(): Response {
  return new Response(
    JSON.stringify({
      data: { items: [], meta: { total: 0 }, taxonomy: served() },
      error: null,
    }),
    {
      status: 200,
      headers: { "Content-Type": "application/json" },
    },
  );
}

async function executeSideEffectsQuery(
  client: QueryClient,
  medicationId: string,
): Promise<void> {
  const queryKey = queryKeys.medicationSideEffects(medicationId, "en");
  const options = client.getQueryCache().find({ queryKey, exact: true })
    ?.options as
    | {
        queryFn?: unknown;
        initialPageParam?: unknown;
        getNextPageParam?: unknown;
      }
    | undefined;
  if (typeof options?.queryFn !== "function") {
    throw new Error("Side-effects query function was not registered");
  }
  try {
    await client.fetchInfiniteQuery({
      queryKey,
      queryFn: options.queryFn as never,
      initialPageParam: options.initialPageParam as never,
      getNextPageParam: options.getNextPageParam as never,
    });
  } catch {
    // The settled error is the state under test.
  }
}

async function waitForQueryStatus(
  client: QueryClient,
  medicationId: string,
  status: "error" | "success",
): Promise<void> {
  await vi.waitFor(() => {
    expect(
      client.getQueryState(queryKeys.medicationSideEffects(medicationId, "en"))
        ?.status,
    ).toBe(status);
  });
}

describe("<SideEffectsSection> — failed reads", () => {
  it.each([
    {
      failure: "HTTP",
      response: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ data: null, error: "service unavailable" }),
            {
              status: 503,
              headers: { "Content-Type": "application/json" },
            },
          ),
        ),
    },
    {
      failure: "non-JSON",
      response: () =>
        Promise.resolve(
          new Response("<html>not json</html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
        ),
    },
    {
      failure: "rejected",
      response: () => Promise.reject(new TypeError("network unavailable")),
    },
  ])(
    "renders Retry instead of the empty state after a $failure failure",
    async ({ response }) => {
      const client = makeClient();
      const fetchMock = vi.fn(response);
      vi.stubGlobal("fetch", fetchMock);

      render(<SideEffectsSection medicationId="med-failure" />, client);
      await executeSideEffectsQuery(client, "med-failure");
      await waitForQueryStatus(client, "med-failure", "error");
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const html = render(
        <SideEffectsSection medicationId="med-failure" />,
        client,
      );

      expect(html).toContain('data-slot="query-error-card"');
      expect(html).toContain('role="alert"');
      expect(html).toContain(en.common.loadFailed);
      expect(html).toContain(en.common.retry);
      expect(html).not.toContain(en.medications.sideEffects.emptyState);
    },
  );

  it("retries the failed query and renders the genuine empty response", async () => {
    const client = makeClient();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("network unavailable"))
      .mockResolvedValueOnce(emptySideEffectsResponse());
    vi.stubGlobal("fetch", fetchMock);

    render(<SideEffectsSection medicationId="med-retry" />, client);
    await executeSideEffectsQuery(client, "med-retry");
    await waitForQueryStatus(client, "med-retry", "error");
    const errorHtml = render(
      <SideEffectsSection medicationId="med-retry" />,
      client,
    );
    expect(errorHtml).toContain(en.common.retry);
    expect(errorCardCapture.onRetry).toBeTypeOf("function");

    errorCardCapture.onRetry?.();
    await waitForQueryStatus(client, "med-retry", "success");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const recoveredHtml = render(
      <SideEffectsSection medicationId="med-retry" />,
      client,
    );
    expect(recoveredHtml).not.toContain('data-slot="query-error-card"');
    expect(recoveredHtml).toContain(en.medications.sideEffects.emptyState);
  });
});

describe("<SideEffectsSection> — surface render", () => {
  it("renders the section heading and add-CTA in English", () => {
    const client = makeClient();
    seedSideEffects(client, "med-1", []);
    const html = render(<SideEffectsSection medicationId="med-1" />, client);
    expect(html).toContain("Side effects");
    // v1.4.28 — the CTA dropped its qualifier so the chip stops
    // overflowing the side-effects card on narrow viewports. The
    // section title carries the context.
    expect(html).toContain(">Log<");
    expect(html).not.toContain("Log side effect");
  });

  it("renders the section heading and add-CTA in German", () => {
    const client = makeClient();
    seedSideEffects(client, "med-1", [], "de");
    const html = render(
      <SideEffectsSection medicationId="med-1" />,
      client,
      "de",
    );
    expect(html).toContain("Nebenwirkungen");
    expect(html).toContain(">Erfassen<");
    expect(html).not.toContain("Nebenwirkung erfassen");
  });

  it("renders the empty-state copy when no rows are seeded", () => {
    const client = makeClient();
    seedSideEffects(client, "med-1", []);
    const html = render(<SideEffectsSection medicationId="med-1" />, client);
    expect(html).toContain("Nothing logged in the last 30 days");
  });
});

describe("<SideEffectsSection> — timeline rows", () => {
  it("renders entry label, category badge, and severity label", () => {
    const client = makeClient();
    seedSideEffects(client, "med-1", [
      {
        id: "se-1",
        category: "GI",
        entry: "NAUSEA",
        severity: 2,
        occurredAt: "2026-05-13T08:00:00.000Z",
        notes: null,
      },
    ]);
    const html = render(<SideEffectsSection medicationId="med-1" />, client);
    expect(html).toContain("Nausea");
    expect(html).toContain("Gastrointestinal");
    expect(html).toContain("Moderate");
  });

  it.each(["en", "de"] as const)(
    "names no category on a medication whose picker has none (%s)",
    (locale) => {
      const client = makeClient();
      const row = {
        severity: 2,
        occurredAt: "2026-05-13T08:00:00.000Z",
        notes: null,
      };
      seedSideEffects(
        client,
        "med-1",
        [
          { ...row, id: "a", category: "COGNITIVE", entry: "HEADACHE" },
          { ...row, id: "b", category: "GENERAL", entry: "SKIN_REACTION" },
          { ...row, id: "c", category: "GI", entry: "NAUSEA" },
          {
            ...row,
            id: "d",
            category: "INJECTION_SITE",
            entry: "INJECTION_REDNESS",
          },
        ],
        locale,
        "OTHER",
      );
      const html = render(
        <SideEffectsSection medicationId="med-1" />,
        client,
        locale,
      );
      const rows = html.match(/<li[\s\S]*?<\/li>/g) ?? [];
      expect(rows).toHaveLength(4);
      // The severity is the only badge of a row.
      for (const markup of rows) {
        expect(markup.match(/data-slot="badge"/g)).toHaveLength(1);
      }
      expect(html).toContain(locale === "en" ? "Headache" : "Kopfschmerzen");
      expect(html).not.toContain(locale === "en" ? "Cognitive" : "Kognition");
    },
  );

  it("renders multi-category rows independently", () => {
    const client = makeClient();
    seedSideEffects(client, "med-1", [
      {
        id: "se-1",
        category: "GI",
        entry: "NAUSEA",
        severity: 1,
        occurredAt: "2026-05-13T08:00:00.000Z",
        notes: null,
      },
      {
        id: "se-2",
        category: "GLP1_SPECIFIC",
        entry: "EARLY_SATIETY",
        severity: 4,
        occurredAt: "2026-05-12T08:00:00.000Z",
        notes: "felt full after two bites",
      },
    ]);
    const html = render(<SideEffectsSection medicationId="med-1" />, client);
    expect(html).toContain("Nausea");
    expect(html).toContain("Mild");
    expect(html).toContain("Early satiety");
    expect(html).toContain("GLP-1 specific");
    expect(html).toContain("Severe");
    expect(html).toContain("felt full after two bites");
  });

  it("says that a note cannot be read, instead of showing none", () => {
    const client = makeClient();
    seedSideEffects(client, "med-1", [
      {
        id: "se-unreadable",
        category: "GENERAL",
        entry: "OTHER",
        severity: 2,
        occurredAt: "2026-05-13T08:00:00.000Z",
        notes: null,
      },
    ]);
    const html = render(<SideEffectsSection medicationId="med-1" />, client);
    expect(html).toContain("Other");
    expect(html).toContain("Stored value could not be read");
  });

  it("shows the recent-30-days label when items are present", () => {
    const client = makeClient();
    seedSideEffects(client, "med-1", [
      {
        id: "se-1",
        category: "COGNITIVE",
        entry: "BRAIN_FOG",
        severity: 3,
        occurredAt: "2026-05-13T08:00:00.000Z",
        notes: null,
      },
    ]);
    const html = render(<SideEffectsSection medicationId="med-1" />, client);
    expect(html).toContain("Last 30 days");
  });

  it("translates the severity-label ladder via the i18n helper", () => {
    const client = makeClient();
    seedSideEffects(client, "med-1", [
      {
        id: "a",
        category: "GI",
        entry: "NAUSEA",
        severity: 1,
        occurredAt: "2026-05-13T08:00:00.000Z",
        notes: null,
      },
      {
        id: "b",
        category: "GI",
        entry: "VOMITING",
        severity: 5,
        occurredAt: "2026-05-13T09:00:00.000Z",
        notes: null,
      },
    ]);
    const html = render(<SideEffectsSection medicationId="med-1" />, client);
    expect(html).toContain("Mild");
    expect(html).toContain("Very severe");
  });

  it("narrows the date column to w-14 at narrow viewports (D-H7)", () => {
    // The earlier `w-[5.5rem]` (88 px) date column overspec pushed
    // the category badge + entry label + severity chip's left slot
    // into a wrap-prone shape at 320 px. The narrowed `w-14` (56 px)
    // fits the longest short-date variant ("15. Mai") with slack
    // and recovers 32 px for the free-text notes.
    const client = makeClient();
    seedSideEffects(client, "med-1", [
      {
        id: "se-1",
        category: "GI",
        entry: "NAUSEA",
        severity: 2,
        occurredAt: "2026-05-13T08:00:00.000Z",
        notes: null,
      },
    ]);
    const html = render(<SideEffectsSection medicationId="med-1" />, client);
    // Class attribute order in SSR depends on JSX prop order; match
    // either order so the assertion stays stable across React minor
    // versions.
    const dateCell = html.match(
      /<p[^>]*data-slot="side-effect-row-date"[^>]*>|<p[^>]*class="[^"]*w-14[^"]*"[^>]*data-slot="side-effect-row-date"/,
    );
    expect(dateCell).not.toBeNull();
    // Source-of-truth check via the rendered HTML — pin both the
    // adoption (`w-14`) and the absence (`w-[5.5rem]`).
    expect(html).toContain('data-slot="side-effect-row-date"');
    const tagWithSlot = html.match(
      /<p[^>]*data-slot="side-effect-row-date"[^>]*>/,
    );
    expect(tagWithSlot?.[0]).toContain("w-14");
    expect(tagWithSlot?.[0]).not.toContain("w-[5.5rem]");
  });

  it("renders German entry and category labels when locale=de", () => {
    const client = makeClient();
    seedSideEffects(
      client,
      "med-1",
      [
        {
          id: "se-1",
          category: "INJECTION_SITE",
          entry: "INJECTION_REDNESS",
          severity: 2,
          occurredAt: "2026-05-13T08:00:00.000Z",
          notes: null,
        },
      ],
      "de",
    );
    const html = render(
      <SideEffectsSection medicationId="med-1" />,
      client,
      "de",
    );
    expect(html).toContain("Injektionsstelle");
    expect(html).toContain("Rötung Einstichstelle");
    expect(html).toContain("Mittel");
  });
});

describe("<SideEffectsSection> — paging", () => {
  function sideEffectsResponse(
    items: Array<{ id: string; occurredAt: string }>,
    truncated = false,
  ): Response {
    return new Response(
      JSON.stringify({
        data: {
          items: items.map((row) => ({
            ...row,
            category: "GI",
            entry: "NAUSEA",
            entryLabel: "Nausea",
            severity: 2,
            notes: null,
          })),
          meta: { total: items.length },
          taxonomy: served(),
        },
        error: null,
        // The route's cap on the envelope: a row past this page exists.
        meta: { truncated, limit: 50 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  it("offers no next page after an exactly full one the route says is complete", async () => {
    const base = Date.parse("2026-05-20T12:00:00.000Z");
    const fullPage = Array.from({ length: 50 }, (_, i) => ({
      id: `se-full-${i}`,
      occurredAt: new Date(base - i * 60_000).toISOString(),
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(sideEffectsResponse(fullPage, false)),
    );
    const client = makeClient();
    render(<SideEffectsSection medicationId="med-full" />, client);
    await executeSideEffectsQuery(client, "med-full");
    await waitForQueryStatus(client, "med-full", "success");
    const html = render(<SideEffectsSection medicationId="med-full" />, client);
    expect(html).not.toContain(en.medications.sideEffects.loadMore);
  });

  it("offers a next page when the route says one exists, and asks for the entries before it", async () => {
    const base = Date.parse("2026-05-20T12:00:00.000Z");
    const firstPage = Array.from({ length: 50 }, (_, i) => ({
      id: `se-${i}`,
      occurredAt: new Date(base - i * 60_000).toISOString(),
    }));
    const oldest = firstPage[firstPage.length - 1];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sideEffectsResponse(firstPage, true))
      // The boundary entry comes back once more and is shown once.
      .mockResolvedValueOnce(
        sideEffectsResponse([
          oldest,
          { id: "se-older", occurredAt: "2026-05-01T08:00:00.000Z" },
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    const client = makeClient();
    render(<SideEffectsSection medicationId="med-paged" />, client);
    await executeSideEffectsQuery(client, "med-paged");
    await waitForQueryStatus(client, "med-paged", "success");

    const firstHtml = render(
      <SideEffectsSection medicationId="med-paged" />,
      client,
    );
    expect(firstHtml).toContain(en.medications.sideEffects.loadMore);

    await client
      .getQueryCache()
      .find({
        queryKey: queryKeys.medicationSideEffects("med-paged", "en"),
        exact: true,
      })
      ?.fetch(undefined, { meta: { fetchMore: { direction: "forward" } } });

    const secondUrl = new URL(
      String(fetchMock.mock.calls[1]?.[0]),
      "http://localhost",
    );
    expect(secondUrl.searchParams.get("to")).toBe(
      new Date(Date.parse(oldest.occurredAt) + 1).toISOString(),
    );
    const firstUrl = new URL(
      String(fetchMock.mock.calls[0]?.[0]),
      "http://localhost",
    );
    expect(secondUrl.searchParams.get("from")).toBe(
      firstUrl.searchParams.get("from"),
    );

    const secondHtml = render(
      <SideEffectsSection medicationId="med-paged" />,
      client,
    );
    // 50 + 1 new, the repeated boundary entry dropped; a short page ends it.
    expect(secondHtml).toContain("(51)");
    expect(secondHtml).not.toContain(en.medications.sideEffects.loadMore);
  });
});
