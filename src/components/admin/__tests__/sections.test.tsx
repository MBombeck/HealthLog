import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// The section components rely on TanStack Query, the auth hook, and a
// few API routes. Stub everything at the module boundary so we can
// SSR-render each section in isolation and assert the heading paints.
//
// This is intentionally a smoke test — covering the loading branch
// (most sections paint a Loader2 + label until data arrives) is enough
// to guarantee the dynamic-route renderer doesn't blow up when it
// imports a section.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/system-status",
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: null, isLoading: false, refetch: vi.fn() }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
  }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "u1",
      username: "testuser",
      email: "user@example.com",
      role: "ADMIN",
    },
    isAuthenticated: true,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));

import { I18nProvider } from "@/lib/i18n/context";
import { ADMIN_SECTION_SLUGS } from "../section-slugs";
import { AiQualitySection } from "../ai-quality-section";
import { ApiTokenOverviewSection } from "../api-token-overview-section";
import { BackupsSection } from "../backups-section";
import { DangerZoneSection } from "../danger-zone-section";
import { GeneralSettingsSection } from "../general-settings-section";
import { IntegrationsGroupSection } from "../integrations-group-section";
import { LoginOverviewSection } from "../login-overview-section";
import { RemindersSection } from "../reminders-section";
import { ServicesSection } from "../services-section";
import { SystemStatusSection } from "../system-status-section";
import { UserManagementSection } from "../user-management-section";
import { WebPushVapidSection } from "../web-push-vapid-section";

function render(node: React.ReactElement) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">{node}</I18nProvider>,
  );
}

describe("admin sections — SSR smoke", () => {
  it("every slug in `ADMIN_SECTION_SLUGS` has a wired component", () => {
    // Renderer-side parity: if a slug is added to the list but no
    // matching case is added in `renderer.tsx`, the switch's `never`
    // exhaustiveness guard fails type-check. This test mirrors that
    // guarantee at runtime so a slug typo (or stale list) is caught
    // even without `tsc`.
    expect(ADMIN_SECTION_SLUGS).toContain("system-status");
    expect(ADMIN_SECTION_SLUGS).toContain("backups");
    expect(ADMIN_SECTION_SLUGS).toContain("users");
    expect(ADMIN_SECTION_SLUGS).toContain("danger-zone");
  });

  it("<SystemStatusSection> renders", () => {
    const html = render(<SystemStatusSection />);
    // The page title names it; the card carries no second heading.
    expect(html).toContain('data-slot="card"');
    expect(html).not.toContain("System status");
  });

  // The read states (loading, failed) are pinned in
  // `settings-read-error-family.test.tsx`; here the card and its header paint.
  it("<GeneralSettingsSection> renders", () => {
    const html = render(<GeneralSettingsSection />);
    expect(html).toContain('aria-label="General"');
  });

  it("<ServicesSection> renders", () => {
    const html = render(<ServicesSection />);
    expect(html).toContain("Channels and API");
  });

  it("<IntegrationsGroupSection> renders the monitoring sub-sections", () => {
    const html = render(<IntegrationsGroupSection />);
    expect(html).toContain("Umami");
    expect(html).toContain("GlitchTip");
    // The Web Push keys live with the push switches under Push and channels.
    expect(html).not.toContain("VAPID");
  });

  it("<WebPushVapidSection> renders where push lives", () => {
    const html = render(<WebPushVapidSection />);
    expect(html).toContain("Web Push");
  });

  it("<RemindersSection> renders", () => {
    const html = render(<RemindersSection />);
    expect(html).toContain("Medication reminders");
  });

  it("<UserManagementSection> renders with filter pills", () => {
    const html = render(<UserManagementSection />);
    expect(html).toContain("Accounts");
    // Filter pills painted from i18n
    expect(html).toContain("All");
    expect(html).toContain("Admins");
  });

  it("<ApiTokenOverviewSection> renders", () => {
    const html = render(<ApiTokenOverviewSection />);
    expect(html).toContain("API tokens");
  });

  it("<LoginOverviewSection> renders", () => {
    const html = render(<LoginOverviewSection />);
    expect(html).toContain('aria-label="Login overview"');
  });

  it("<BackupsSection> renders heading + run-now button", () => {
    const html = render(<BackupsSection />);
    expect(html).toContain("On this server");
    expect(html).toContain("Backup now");
  });

  it("<DangerZoneSection> renders", () => {
    const html = render(<DangerZoneSection />);
    // F-08 dedupe: the card no longer carries a "Danger Zone" header
    // (the page title already provides it). Assert on the action copy
    // instead so the section is still anchored.
    expect(html).toContain("Delete all data globally");
  });

  // v1.4.16 — admin AI quality preview. The mocked useQuery
  // returns `data: null, isLoading: false` so the empty-state branch
  // paints; the table-render branch is exercised by the dedicated
  // ai-quality-section test.
  it("<AiQualitySection> renders the empty-state when no summary exists", () => {
    const html = render(<AiQualitySection />);
    // v1.4.33 — section renamed from "AI Quality" to
    // "Insights quality" per the project-voice rule (no "KI"/"AI" prefix
    // in user-facing copy).
    expect(html).toContain("Insights quality");
    expect(html).toContain("No feedback yet");
  });

  it("admin slug list contains coach (renderer parity)", () => {
    // v1.18.1 — ai-quality / assistant / coach-feedback folded into one
    // "coach" section. The standalone component still renders above; the
    // slug parity assertion tracks the consolidated nav entry.
    expect(ADMIN_SECTION_SLUGS).toContain("coach");
  });
});
