/**
 * The sources screen offers no row that leaves `/onboarding` during the first
 * run. Until the account is stamped (`onboardingCompletedAt`), the proxy sends
 * every page outside `/onboarding` back to it (`src/proxy.ts`), so a link to
 * the import or the admin page would only land on this screen again. In a run
 * started again from Settings both rows are offered.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import { primeLocales } from "@/__tests__/helpers/prime-locales";
import type { OnboardingStateDto } from "@/lib/onboarding/needs";

const auth = vi.hoisted(() => ({
  user: null as null | {
    role: string;
    onboardingCompletedAt: string | null;
  },
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: auth.user }) }));
vi.mock("@/hooks/use-mounted", () => ({ useMounted: () => false }));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined }),
}));
vi.mock("@/components/settings/integrations/shared", () => ({
  useIntegrationStatuses: () => ({ data: undefined }),
}));
vi.mock("@/components/onboarding/person-flow", () => ({
  usePersonFlow: () => ({
    record: vi.fn(),
    advance: vi.fn(),
    fail: vi.fn(),
  }),
}));

const { SourcesScreen } = await import("../sources-screen");

primeLocales("en");

function render(): string {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <SourcesScreen state={{} as OnboardingStateDto} plan={null} />
    </I18nProvider>,
  );
}

describe("sources screen in the first run", () => {
  it("offers neither the import nor the admin page before the account is stamped", () => {
    auth.user = { role: "ADMIN", onboardingCompletedAt: null };
    const html = render();
    expect(html).toContain('data-slot="onboarding-sources"');
    expect(html).not.toContain('data-slot="onboarding-source-file"');
    expect(html).not.toContain('data-slot="onboarding-source-admin"');
    expect(html).not.toContain('href="/settings/export"');
    expect(html).not.toContain('href="/admin/integrations');
  });

  it("offers both in a run started again from Settings", () => {
    auth.user = {
      role: "ADMIN",
      onboardingCompletedAt: "2026-11-01T10:00:00.000Z",
    };
    const html = render();
    expect(html).toContain('data-slot="onboarding-source-file"');
    expect(html).toContain('data-slot="onboarding-source-admin"');
  });

  it("offers the admin page to an admin only", () => {
    auth.user = {
      role: "USER",
      onboardingCompletedAt: "2026-11-01T10:00:00.000Z",
    };
    const html = render();
    expect(html).toContain('data-slot="onboarding-source-file"');
    expect(html).not.toContain('data-slot="onboarding-source-admin"');
  });
});
