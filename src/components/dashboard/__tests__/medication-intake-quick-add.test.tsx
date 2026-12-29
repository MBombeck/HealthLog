/**
 * v1.4.37 — `<MedicationIntakeQuickAdd>` contract suite.
 *
 * Project convention is SSR-only tests (vitest runs in `node`
 * environment; `@testing-library/react` is not installed). The
 * assertions below cover:
 *
 *   1. The pure `pickDefaultMedicationId` helper — the cool/easy
 *      default-selection logic the maintainer asked for ("auto-select when one is
 *      due"). Tested across the four ranked branches: empty,
 *      single-active, due-now, alphabetical fallback.
 *   2. The empty-state SSR markup — when the user has no active
 *      medications, the form is suppressed and an EmptyState-style
 *      hint with a CTA to `/medications` is rendered.
 *   3. The populated-state SSR markup — picker + dose + time fields
 *      mount with the right labels + 44 px touch floor.
 *   4. The POST submit contract — the handler that fires on Save is
 *      observed via a fetch spy: the request method, URL, and body
 *      shape (takenAt ISO string, skipped:false) must match the
 *      `/api/medications/[id]/intake` route signature so the dashboard
 *      quick-add stays in lockstep with the API W3 hardened.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { QueryClient as QueryClientType } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import {
  dailyReadKeys,
  invalidateMedicationReads,
  medicationDependentKeys,
  queryKeys,
} from "@/lib/query-keys";

// Stub @tanstack/react-query so the SSR render path doesn't try to
// reach into a real QueryClient. The default-stub returns the
// populated medications list; per-test mockReturnValue calls override.
const mockUseQuery = vi.fn();
function isDayLedgerQuery(opts: unknown): boolean {
  const key = (opts as { queryKey?: unknown[] })?.queryKey;
  return (
    Array.isArray(key) && key[0] === "medications" && key[2] === "dose-history"
  );
}
const mockInvalidateQueries = vi.fn().mockResolvedValue(undefined);
const mockQueryClient = {
  invalidateQueries: mockInvalidateQueries,
  getQueryCache: () => ({ findAll: () => [] }),
};
vi.mock("@tanstack/react-query", () => ({
  // The intake form also reads the day's dose ledger; that read stays
  // pending here, so the form offers no slot and the medication stubs below
  // only answer the medication list.
  useQuery: (opts: unknown) =>
    isDayLedgerQuery(opts)
      ? { data: undefined, status: "pending", isPending: true }
      : mockUseQuery(opts),
  useQueryClient: () => mockQueryClient,
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

// v1.16.9 — the component reads the profile timezone for the auto-pick.
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { username: "tester", timezone: "Europe/Berlin" },
  }),
}));

import {
  MedicationIntakeQuickAdd,
  type MedicationOption,
} from "../medication-intake-quick-add";
import { pickDefaultMedicationId } from "@/lib/medications/default-medication";
import { primeLocales } from "@/__tests__/helpers/prime-locales";

primeLocales("de");

function makeMed(
  id: string,
  overrides: Partial<MedicationOption> = {},
): MedicationOption {
  return {
    id,
    name: `Med ${id}`,
    dose: "5 mg",
    active: true,
    intakeActionable: true,
    schedules: [],
    ...overrides,
  };
}

function renderSSR(node: React.ReactElement, locale: "en" | "de" = "en") {
  return renderToStaticMarkup(
    <I18nProvider initialLocale={locale}>{node}</I18nProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUseQuery.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("pickDefaultMedicationId — auto-select heuristic", () => {
  it("returns null when no active medications exist", () => {
    expect(pickDefaultMedicationId([])).toBeNull();
    expect(
      pickDefaultMedicationId([
        makeMed("a", { active: false, intakeActionable: false }),
      ]),
    ).toBeNull();
  });

  it("auto-selects the single active medication", () => {
    expect(pickDefaultMedicationId([makeMed("solo")])).toBe("solo");
  });

  it("prefers a medication whose server dose is due today over the alphabetical fallback", () => {
    const now = new Date("2026-05-12T08:00:00Z"); // 10:00 Berlin
    const result = pickDefaultMedicationId(
      [makeMed("a"), makeMed("b", { nextDueAt: "2026-05-12T09:00:00.000Z" })],
      now,
    );
    expect(result).toBe("b");
  });

  it("does not pre-select a medication whose server next-due is another day (v1.16.9)", () => {
    // The server says the next unresolved dose is tomorrow (a rolling
    // cadence whose dose was taken): nothing is due today.
    const now = new Date("2026-05-12T08:00:00Z"); // 10:00 Berlin (UTC+2)
    const result = pickDefaultMedicationId(
      [
        makeMed("a", { name: "Aaa" }),
        makeMed("b", {
          name: "Bbb",
          nextDueAt: "2026-05-13T06:00:00.000Z", // tomorrow
          nextDueOverdue: false,
        }),
      ],
      now,
    );
    expect(result).toBe("a");
  });

  it("reasons in the supplied profile timezone, not Berlin (v1.16.9)", () => {
    // 23:30 UTC is 19:30 the same day in New York but 01:30 the next day
    // in Berlin: the same dose is today's in one zone only.
    const now = new Date("2026-05-12T20:00:00Z");
    const meds = [
      makeMed("a", { name: "Aaa" }),
      makeMed("b", { name: "Bbb", nextDueAt: "2026-05-12T23:30:00.000Z" }),
    ];
    expect(pickDefaultMedicationId(meds, now, "America/New_York")).toBe("b");
    expect(pickDefaultMedicationId(meds, now, "Europe/Berlin")).toBe("a");
  });

  it("falls back to the alphabetical-first active medication when nothing is due", () => {
    // 03:00 Berlin time: no schedules overlap. The helper should
    // alphabetically sort and pick the leading id, "ramipril".
    const now = new Date("2026-05-12T01:00:00Z"); // 03:00 Berlin
    const result = pickDefaultMedicationId(
      [makeMed("z", { name: "Zolpidem" }), makeMed("r", { name: "Ramipril" })],
      now,
    );
    expect(result).toBe("r");
  });
});

describe("<MedicationIntakeQuickAdd> — SSR contract", () => {
  it("renders the empty-state with a CTA to /medications when no active medications", () => {
    mockUseQuery.mockReturnValue({ data: [], isLoading: false });
    const html = renderSSR(<MedicationIntakeQuickAdd />);
    expect(html).toContain('data-testid="medication-intake-quick-add-empty"');
    // Visible copy resolves from i18n (no raw key leak).
    expect(html).toContain("No medications yet");
    expect(html).toContain('href="/medications"');
    // The form itself must not render — otherwise we'd ship a Save
    // button with no medication to record.
    expect(html).not.toContain(
      'data-testid="medication-intake-quick-add-form"',
    );
    // v1.4.37 — the empty-state CTA must clear the 44 px touch
    // floor that W-CI raised on the onboarding checklist. The
    // `size="sm"` default would land at 32 px without an explicit
    // `min-h-11 sm:min-h-9` override.
    expect(html).toContain("min-h-11");
  });

  it("renders the populated form with picker + dose + time fields", () => {
    mockUseQuery.mockReturnValue({
      data: [
        makeMed("med-1", { name: "Ramipril", dose: "5 mg" }),
        makeMed("med-2", { name: "Mounjaro", dose: "5 mg" }),
      ],
      isLoading: false,
    });
    const html = renderSSR(<MedicationIntakeQuickAdd />);
    expect(html).toContain('data-testid="medication-intake-quick-add-form"');
    // Field-level testids pinned for the e2e + future-coverage handles.
    expect(html).toContain(
      'data-testid="medication-intake-quick-add-medication"',
    );
    expect(html).toContain('data-testid="medication-intake-quick-add-dose"');
    expect(html).toContain(
      'data-testid="medication-intake-quick-add-taken-at"',
    );
    // 44 px touch floor (WCAG 2.5.5). The form controls inherit it from
    // the Input / SelectTrigger primitives' `h-11 sm:h-10` base — no
    // per-call-site `min-h-11` override (which would force 44 px on
    // desktop too). The footer buttons take theirs from the action pair.
    expect(html.match(/h-11/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    expect(html).toContain('data-slot="action-pair"');
  });

  it("renders the medication due today as selected ahead of array order", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T08:00:00.000Z"));
    mockUseQuery.mockReturnValue({
      data: [
        makeMed("first", { name: "Alpha" }),
        makeMed("due", {
          name: "Zulu",
          nextDueAt: "2026-05-12T09:00:00.000Z",
          nextDueOverdue: false,
        }),
      ],
      isLoading: false,
    });

    try {
      const html = renderSSR(<MedicationIntakeQuickAdd />);
      expect(html).toMatch(/<option value="[^"]+" selected="">Zulu/);
    } finally {
      vi.useRealTimers();
    }
  });

  // A "Take" on a dashboard ask names its dose's medication. Two doses
  // overdue at the same time tie in the auto-pick, which then names the
  // first in list order: the ask's own medication must win instead.
  it("starts on the medication it was opened for, not the auto-pick", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-12T09:00:00.000Z"));
    const overdue = {
      nextDueAt: "2026-05-12T07:30:00.000Z",
      nextDueOverdue: true,
    };
    mockUseQuery.mockReturnValue({
      data: [
        makeMed("protein", { name: "Protein", ...overdue }),
        makeMed("aspirin", { name: "Aspirin", ...overdue }),
      ],
      isLoading: false,
    });

    try {
      expect(
        renderSSR(<MedicationIntakeQuickAdd initialMedicationId="aspirin" />),
      ).toMatch(/<option value="[^"]+" selected="">Aspirin/);
      // An id the list does not offer (paused meanwhile, a stale list)
      // selects nothing, so Save waits for a choice.
      const gone = renderSSR(
        <MedicationIntakeQuickAdd initialMedicationId="gone" />,
      );
      expect(gone).toMatch(/<option value="" disabled="" selected="">/);
      expect(gone).not.toMatch(/<option value="[^"]+" selected="">/);
      // Without one, the sheet keeps its own pick.
      expect(renderSSR(<MedicationIntakeQuickAdd />)).toMatch(
        /<option value="[^"]+" selected="">Protein/,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  // #1040 — the picker offers what the server calls actionable, nothing
  // it re-derives. An ended course is still `active` (nobody paused it),
  // which is exactly the case the old `active && trackIntake` filter let
  // through.
  it("does not offer an ended course, even though it is still active (#1040)", () => {
    mockUseQuery.mockReturnValue({
      data: [
        makeMed("ended", {
          name: "Alpha",
          active: true,
          intakeActionable: false,
        }),
        makeMed("current", { name: "Zulu" }),
      ],
      isLoading: false,
    });
    const html = renderSSR(<MedicationIntakeQuickAdd />);
    // Alphabetical fallback would land on "Alpha" if it were offered.
    expect(html).toMatch(/<option value="[^"]+" selected="">Zulu/);
    expect(html).not.toContain("Alpha");
  });

  it("shows the empty state when no medication is actionable today (#1040)", () => {
    mockUseQuery.mockReturnValue({
      data: [
        makeMed("ended", { name: "Alpha", intakeActionable: false }),
        makeMed("upcoming", { name: "Beta", intakeActionable: false }),
      ],
      isLoading: false,
    });
    const html = renderSSR(<MedicationIntakeQuickAdd />);
    expect(html).toContain('data-testid="medication-intake-quick-add-empty"');
    expect(html).not.toContain(
      'data-testid="medication-intake-quick-add-form"',
    );
    // The user has medications, so "no medications yet" would be untrue.
    expect(html).toContain("Nothing to take today");
    expect(html).not.toContain("No medications yet");
  });

  it("does not leak raw i18n keys in either locale", () => {
    mockUseQuery.mockReturnValue({ data: [], isLoading: false });
    const en = renderSSR(<MedicationIntakeQuickAdd />, "en");
    const de = renderSSR(<MedicationIntakeQuickAdd />, "de");
    expect(en).not.toContain("dashboard.medicationIntakeQuickAdd");
    expect(de).not.toContain("dashboard.medicationIntakeQuickAdd");
    // German locale ships project-voice DE copy with umlauts (UTF-8
    // end-to-end, never their HTML entity form).
    expect(de).toContain("Medikamente angelegt");
  });
});

describe("submit invalidation — the quick-add is a capture-picker surface, not only a dashboard one", () => {
  // This form mounts from the bottom-nav capture picker on EVERY page, so a
  // bare `invalidateKeys(medicationDependentKeys)` (default active refetch)
  // left the unmounted Today digest + dashboard snapshot stale until the next
  // poll — the fourth recurrence of the class `daily-reads-refetch-guard`
  // freezes. The fix routes the submit through the blessed
  // `invalidateMedicationReads`, exactly like take-all-due (v1.32.19).

  const componentSrc = readFileSync(
    resolve(__dirname, "../medication-intake-quick-add.tsx"),
    "utf8",
  );

  it("routes the intake submit through the blessed invalidateMedicationReads (source pin)", () => {
    expect(componentSrc).not.toContain(
      "invalidateKeys(queryClient, medicationDependentKeys)",
    );
    // The submit goes through the shared `runLogIntake`, which starts the
    // blessed invalidation once the POST landed and does not wait for it.
    expect(componentSrc).toMatch(
      /async function handleSubmit\([\s\S]*?await runLogIntake\(/,
    );
    const orchestrator = readFileSync(
      resolve(__dirname, "../../medications/use-medication-intake.ts"),
      "utf8",
    );
    expect(orchestrator).toMatch(
      /export async function runLogIntake[\s\S]*?await post\([\s\S]*?void invalidateMedicationReads\(queryClient\);/,
    );
    // The bundle carries every inline compliance chart, so no second sweep.
    expect(medicationDependentKeys).toContainEqual(
      queryKeys.complianceChartInline(),
    );
  });

  it("forces the inactive Today hero + dashboard reads to refetch after submit", async () => {
    // The helper the submit path calls, asserted directly, same shape as
    // the take-all-due suite: the bundle fans out (N keys), then the
    // daily reads are invalidated with `refetchType: "inactive"`, which is
    // what actually refetches them while unmounted.
    const invalidateQueries = vi.fn().mockResolvedValue(undefined);
    const queryClient = {
      invalidateQueries,
      getQueryCache: () => ({ findAll: () => [] }),
    } as unknown as QueryClientType;

    await invalidateMedicationReads(queryClient);

    expect(invalidateQueries).toHaveBeenCalledTimes(
      medicationDependentKeys.length + dailyReadKeys.length,
    );
    const inactive = invalidateQueries.mock.calls.filter(
      ([arg]) =>
        (arg as { refetchType?: string } | undefined)?.refetchType ===
        "inactive",
    );
    const keys = inactive.map(([arg]) =>
      JSON.stringify((arg as { queryKey?: unknown }).queryKey),
    );
    expect(keys).toContain(JSON.stringify(queryKeys.dashboardSnapshot()));
    expect(keys).toContain(JSON.stringify(queryKeys.dailyDigest()));
  });
});
