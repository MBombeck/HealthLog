import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import de from "../../../../messages/de.json";
import en from "../../../../messages/en.json";

const healthySchedule = {
  lastSuccessAt: "2026-09-01T03:00:00.000Z",
  lastSuccessAgeDays: 2,
  staleAfterDays: 9,
  stale: false,
  lastRun: {
    at: "2026-09-01T03:00:12.000Z",
    state: "completed" as const,
    error: null,
  },
  lastRunFailed: false,
  lastRunIncomplete: false,
};

const mocks = vi.hoisted(() => ({
  // Mutable so one file can render both a healthy schedule and a broken one;
  // the query mock reads it on every render.
  queryData: { rows: [], preWipeCopyDays: 14 } as Record<string, unknown>,
}));

/**
 * v1.4.15 — `/admin/backups` empty state.
 *
 * The previous build rendered a single-line `<p>No backups recorded
 * yet.</p>` inside the card. Brand-new admins didn't realise the "Run
 * backup now" CTA in the header was the way to create one, so the page
 * felt inert. The new EmptyState primitive duplicates the header CTA
 * inside the card so the action is right next to the explanation.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/backups",
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: mocks.queryData,
    isLoading: false,
    isError: false,
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
    variables: undefined,
  }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "u1", username: "testuser", role: "ADMIN" },
    isAuthenticated: true,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));

import { I18nProvider } from "@/lib/i18n/context";
import { BackupsSection } from "../backups-section";
import { uploadedRecordCount } from "../backups/use-backup-upload";
import { primeLocales } from "@/__tests__/helpers/prime-locales";

primeLocales("de");

function render(locale: "en" | "de" = "en") {
  mocks.queryData = {
    rows: [],
    preWipeCopyDays: 14,
    schedule: healthySchedule,
  };
  return renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>
      <BackupsSection />
    </I18nProvider>,
  );
}

describe("BackupsSection — empty state", () => {
  it("renders the EmptyState primitive when no backups exist", () => {
    const html = render();
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('data-slot="empty-state-title"');
  });

  it("says it with the localized title alone", () => {
    const html = render();
    expect(html).toContain("No backups yet");
    expect(html).not.toContain(
      "Backups run automatically every Sunday at 03:00",
    );
  });

  it("offers Backup now once, as the card action", () => {
    const html = render();
    // The empty line carries no second copy of the card's own action:
    // two buttons that do the same thing, 70 px apart, read as a mistake.
    const matches = (html.match(/Backup now/g) ?? []).length;
    expect(matches).toBe(1);
    expect(html).toContain('data-testid="backup-run-now"');
  });

  it("uses the full muted semantic color for localized upload help", () => {
    const english = render();
    const german = render("de");
    const helpElement = english.match(
      /<[^>]+data-slot="backup-upload-help"[^>]*>/,
    )?.[0];
    const className = helpElement?.match(/\bclass="([^"]*)"/)?.[1] ?? "";

    expect(english).toContain(".json or .json.gz, up to 512\u00a0MB");
    expect(german).toContain(".json oder .json.gz, bis 512\u00a0MB");
    expect(helpElement).toBeDefined();
    expect(className.split(/\s+/)).toContain("text-muted-foreground");
    expect(className).not.toMatch(/\b(?:opacity-\d+|text-\S+\/\d+)\b/);
  });

  it("names the instance-wide effect on the opt-in that carries it, in both catalogs", () => {
    // The restore rewrites the host's own settings only when the operator
    // ticks the box, so the warning belongs to the box rather than to the
    // sentence above it — and the box has to say what it turns on.
    expect(de.admin.section.backups.restoreInstanceSettingsLabel).toMatch(
      /instanzweite Einstellungen/i,
    );
    expect(de.admin.section.backups.restoreInstanceSettingsHint).toMatch(
      /Installation/,
    );
    expect(en.admin.section.backups.restoreInstanceSettingsLabel).toMatch(
      /instance settings/i,
    );
    expect(en.admin.section.backups.restoreInstanceSettingsHint).toMatch(
      /installation/i,
    );
  });
});

/**
 * The gap that let a weekly backup stop for a month and a half without anyone
 * noticing: the page rendered whatever rows it had, and a copy from six weeks
 * ago is indistinguishable from Sunday's until somebody subtracts the dates.
 */
describe("BackupsSection — schedule health", () => {
  function withSchedule(schedule: Record<string, unknown>) {
    mocks.queryData = { rows: [], preWipeCopyDays: 14, schedule };
    return renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <BackupsSection />
      </I18nProvider>,
    );
  }

  it("stays quiet while the schedule is healthy", () => {
    const html = render();
    expect(html).not.toContain('data-slot="backup-schedule-notice"');
  });

  it("says so when the newest scheduled copy has gone stale", () => {
    const html = withSchedule({
      ...healthySchedule,
      lastSuccessAt: "2026-07-19T03:00:00.000Z",
      lastSuccessAgeDays: 46,
      stale: true,
      lastRun: null,
      lastRunFailed: false,
      lastRunIncomplete: false,
    });

    expect(html).toContain('data-slot="backup-schedule-notice"');
    expect(html).toContain("The weekly backup has stopped");
    expect(html).toContain("46");
  });

  it("names the reason when the last scheduled run failed", () => {
    const html = withSchedule({
      ...healthySchedule,
      lastRun: {
        at: "2026-08-30T03:46:00.000Z",
        state: "failed",
        error: "job timed out",
      },
      lastRunFailed: true,
      lastRunIncomplete: false,
    });

    expect(html).toContain("The last scheduled backup run failed");
    expect(html).toContain("job timed out");
  });

  it("shows no count beside the title while there is nothing to count", () => {
    expect(render()).not.toContain('data-slot="badge"');
  });

  it("says so when the last run completed without every account", () => {
    const html = withSchedule({
      ...healthySchedule,
      lastRun: {
        at: "2026-08-30T03:46:00.000Z",
        state: "completed",
        error: "1 of 2 accounts got no copy",
      },
      lastRunIncomplete: true,
    });

    expect(html).toContain('data-slot="backup-schedule-notice"');
    expect(html).toContain("1 of 2 accounts got no copy");
    expect(html).not.toContain("The last scheduled backup run failed");
  });

  it("survives a response that predates the schedule field", () => {
    mocks.queryData = { rows: [], preWipeCopyDays: 14 };
    expect(() =>
      renderToStaticMarkup(
        <I18nProvider initialLocale="en">
          <BackupsSection />
        </I18nProvider>,
      ),
    ).not.toThrow();
  });
});

describe("backup upload outcome", () => {
  it("includes health profile fact revisions in the restored record total", () => {
    expect(
      uploadedRecordCount({
        measurements: 1,
        medications: 2,
        intakeEvents: 3,
        moodEntries: 4,
        healthProfileFactRevisions: 5,
      }),
    ).toBe(15);
  });
});
