import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The admin token overview is the owner's token list with whose token it is
 * in front (`AccessTable`): one table at every width, the access in chips,
 * the state as the server resolved it, closed tokens behind the toggle.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/api-tokens",
}));

const token = {
  lastUsedAt: null,
  expiresAt: null,
  createdAt: "2026-05-01T08:00:00Z",
  revoked: false,
  state: "active",
  user: { id: "u1", username: "testuser" },
};

const sampleTokens = [
  { ...token, id: "t1", name: "iOS app", permissions: ["*"] },
  {
    ...token,
    id: "t2",
    name: "Local script",
    permissions: ["health:read", "health:write"],
    // The server says expired; the list must not second-guess it.
    expiresAt: "2999-01-01T00:00:00Z",
    state: "expired",
  },
  {
    ...token,
    id: "t3",
    name: "Old scanner",
    permissions: ["documents:write"],
    revoked: true,
    state: "revoked",
  },
];

let query: Record<string, unknown> = {};
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => query,
}));

import { I18nProvider } from "@/lib/i18n/context";
import { ApiTokenOverviewSection } from "../api-token-overview-section";

function render() {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <ApiTokenOverviewSection />
    </I18nProvider>,
  );
}

describe("ApiTokenOverviewSection — the shared token list", () => {
  it("is one table with the owner in front and no scroll wrapper", () => {
    query = { data: sampleTokens, isLoading: false, isError: false };
    const html = render();
    expect(html.match(/<table/g)).toHaveLength(1);
    expect(html).toContain('data-testid="admin-api-tokens-table"');
    expect(html).not.toContain("overflow-x-auto");
    expect(html).toContain(">testuser<");
  });

  it("names the access in words, never the raw scopes", () => {
    query = { data: sampleTokens, isLoading: false, isError: false };
    const html = render();
    expect(html).toContain(">Full access<");
    // Everything a token may do, not the first scope that has a word.
    expect(html).toContain(">MCP, write<");
    expect(html).toContain(">MCP, read<");
    expect(html).not.toContain("health:read");
  });

  it("shows the state the server resolved and keeps revoked ones folded", () => {
    query = { data: sampleTokens, isLoading: false, isError: false };
    const html = render();
    expect(html).toContain(">Expired<");
    expect(html).not.toContain("Old scanner");
    expect(html).toContain('data-testid="admin-api-tokens-show-revoked"');
    expect(html).not.toContain("—");
  });

  it("names both dates on a phone, where the columns are hidden", () => {
    query = { data: sampleTokens, isLoading: false, isError: false };
    const html = render();
    expect(html).toContain(">Last used: Never<");
    expect(html.match(/>Created: [^<]+</g)).toHaveLength(2);
  });

  it("says a failed read as one, not as an empty list", () => {
    query = {
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("boom"),
      refetch: vi.fn(),
    };
    const html = render();
    expect(html).toContain('data-slot="query-error-card"');
    expect(html).not.toContain("No API tokens yet");
  });
});
