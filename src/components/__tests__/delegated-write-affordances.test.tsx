/**
 * What a delegate is offered, rendered rather than described.
 *
 * v1.36.0 shipped sharing read-only and gated it only in the application
 * chrome. Every feature surface still painted its add button, and a delegate
 * who tapped one met a 403 from a server that was right to refuse. These
 * render the real controls to markup and assert the paint, on the three
 * capability states a session can be in.
 *
 * The suite is SSR-only (`@testing-library/react` is not a dependency here),
 * which bounds what it can prove: it holds the RENDER, never the click. A
 * control that is absent here cannot be tapped, and that is the whole property
 * — but a control that is present here is not proven to work, and a submit
 * path is not proven at all. That leg lives in `e2e/account-sharing.spec.ts`.
 *
 * Mutation checks, run:
 *   - `useRecordCapabilities` answering `canWriteDomain` for every section →
 *     the read-only legs for the intake row and the card menu go red.
 *   - `DeleteButton` dropping its `canManageDomain` bail → "no row delete inside
 *     somebody else's record" goes red; answering it for every section → the
 *     vault leg of "a guardian's row delete follows the section" goes red.
 *   - `TodayAsks` resolving its writing actions without the own-record
 *     check → the ask-card legs go red, printing the check-in button.
 *   - `VorsorgeDashboardCard` dropping its `canManageDomain` bail → the
 *     mark-done leg goes red.
 *   - `EpisodeLinksCard` dropping its `canManageDomain` bail → the link +
 *     upload leg goes red, on the MANAGE arm.
 *   - `delegatedDomains` ignoring the record kind → the guardian legs (the
 *     vault's row delete and the episode card's link + upload inside a
 *     managed profile) go red, and answering the vault for every MANAGE grant
 *     turns the adult-manager legs red instead (#1403).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import type {
  AccountAccess,
  AccountAccessEntry,
} from "@/lib/sharing/account-access-view";
import { delegatedDomains } from "@/lib/sharing/domain-write-support";
import type { ShareDomain } from "@/lib/sharing/scope";

const OWNER = {
  accountId: "acct-owner",
  username: "owner",
  displayName: "Margarethe",
  fullName: null,
  access: "read" as const,
  level: "read" as const,
  sections: null,
  recordKind: "shared" as const,
  canWrite: false,
  writableDomains: [],
  manageableDomains: [],
};

const OWN_RECORD: AccountAccess = {
  accounts: [OWNER],
  active: null,
  canSwitch: true,
};
const READ_ONLY: AccountAccess = {
  accounts: [OWNER],
  active: OWNER,
  canSwitch: true,
};
const WRITABLE: AccountAccess = {
  accounts: [OWNER],
  active: {
    ...OWNER,
    access: "write",
    level: "write",
    canWrite: true,
    writableDomains: delegatedDomains("write", null, "write"),
    manageableDomains: [],
  },
  canSwitch: true,
};
/**
 * v1.38.12 — a MANAGE grant on an adult's record, published as the server
 * publishes it: the sections with a delegated route, and never the vault.
 */
const MANAGING: AccountAccess = {
  accounts: [OWNER],
  active: {
    ...OWNER,
    access: "write",
    level: "manage",
    canWrite: true,
    writableDomains: delegatedDomains("manage", null, "write"),
    manageableDomains: delegatedDomains("manage", null, "manage"),
  },
  canSwitch: true,
};

/**
 * #1403 — a guardian inside a managed profile: the same MANAGE grant, on a
 * record carrying the managed-profile marker, so the vault's guardian routes
 * are published too.
 */
const GUARDING: AccountAccess = {
  accounts: [OWNER],
  active: {
    ...OWNER,
    access: "write",
    level: "manage",
    recordKind: "managed",
    canWrite: true,
    writableDomains: delegatedDomains("manage", null, "write", "managed"),
    manageableDomains: delegatedDomains("manage", null, "manage", "managed"),
  },
  canSwitch: true,
};

/**
 * A grant with a SCOPE, published the way the server publishes one.
 *
 * Every fixture above carries `sections: null`, and that is the hole the
 * section-blind controls lived in: a WRITE grant scoped to one section answers
 * `canWrite: true` like any other, so a control asking the coarse question was
 * offered in sections the grant never opened. The two lists are the level ×
 * scope × route-table intersection, derived here by the same function the
 * server derives them with rather than by hand.
 */
function grant(
  level: AccountAccessEntry["level"],
  sections: ShareDomain[] | null,
): AccountAccess {
  return {
    accounts: [OWNER],
    active: {
      ...OWNER,
      access: level === "read" ? "read" : "write",
      level,
      sections,
      canWrite: level !== "read",
      writableDomains: delegatedDomains(level, sections, "write"),
      manageableDomains: delegatedDomains(level, sections, "manage"),
    },
    canSwitch: true,
  };
}

/** The write answer per section, for the pure helpers that take only that. */
function writeCaps(
  level: AccountAccessEntry["level"],
  sections: ShareDomain[] | null,
) {
  const writable = new Set(delegatedDomains(level, sections, "write"));
  return {
    // A delegate is always inside somebody else's record.
    inSharedRecord: true,
    canWriteDomain: (domain: ShareDomain) => writable.has(domain),
  };
}

const mockAccessRef: { value: AccountAccess } = { value: OWN_RECORD };

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "delegate",
      username: "delegate",
      email: null,
      role: "USER",
      avatarUrl: null,
      // The episode links card lists documents only for an account with the
      // vault switched on; every other surface here ignores the map.
      modules: { inboundDocuments: true },
      accountAccess: mockAccessRef.value,
    },
    isAuthenticated: true,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));

// The Vorsorge summary pushes to the check-in page for a screening reminder.
// Nothing below clicks, so a stub router is enough to let it mount.
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

// Never resolves inside the synchronous render, so every query below stays
// pending and each component paints its own loading branch. The controls this
// file is about live outside that branch.
vi.mock("@/lib/api/api-fetch", () => ({
  apiGet: () => new Promise(() => {}),
  apiPost: () => new Promise(() => {}),
  apiPut: () => new Promise(() => {}),
  apiPatch: () => new Promise(() => {}),
  apiDelete: () => new Promise(() => {}),
}));

import { DeleteButton } from "@/components/data-list/delete-button";
import { SelectionActionBar } from "@/components/data-list/selection-action-bar";
import { MedicationCardMenu } from "@/components/medications/medication-card-menu";
import { MedicationIntakeActions } from "@/components/medications/card-parts/medication-intake-actions";
import {
  admittedCaptureKind,
  visibleCaptureKinds,
} from "@/components/layout/capture-picker";
import { admittedQuickEntry } from "@/components/dashboard/quick-entry-sheets";
import { TodayAsks } from "@/components/dashboard/today-asks";
import { VorsorgeDashboardCard } from "@/components/measurement-reminders/vorsorge-dashboard-card";
import { EpisodeLinksCard } from "@/components/illness/episode-links-card";
import {
  LedgerDoseActions,
  LedgerDoseRow,
} from "@/components/medications/dose-history/ledger-row-item";
import { VaccinationsView } from "@/components/vaccinations/vaccinations-view";
import { VisitsSection } from "@/components/encounters/visits-section";
import type { EncounterDTO } from "@/lib/encounters/dto";
import { queryKeys } from "@/lib/query-keys";
import type { DailyAsk } from "@/lib/daily/asks";
import type { MeasurementReminder } from "@/hooks/use-measurement-reminders";

function render(
  access: AccountAccess,
  node: React.ReactNode,
  /**
   * Seed the cache a query-backed component reads, so it paints its populated
   * branch inside a synchronous render instead of its skeleton. Cheaper and
   * truer than mocking the hook: the component under test is the real one.
   */
  seed?: (client: QueryClient) => void,
): string {
  mockAccessRef.value = access;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  seed?.(queryClient);
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <I18nProvider initialLocale="en">{node}</I18nProvider>
    </QueryClientProvider>,
  );
}

describe("row delete", () => {
  const node = (
    <DeleteButton
      domain="labs"
      onConfirm={() => {}}
      title="Delete?"
      description="Gone."
    />
  );

  it("renders in the caller's own record", () => {
    expect(render(OWN_RECORD, node)).toContain("<button");
  });

  it("is absent inside somebody else's record below MANAGE", () => {
    // Not disabled. A greyed bin still claims the row is the delegate's to
    // remove, and it is not — at either grant level, including for a row the
    // delegate entered themselves.
    expect(render(READ_ONLY, node)).toBe("");
    expect(render(WRITABLE, node)).toBe("");
  });

  it("follows the section for an adult's manager: labs yes, the vault and owner-only rows no", () => {
    // The v1.37.0 hold-back answered "no" for every section; #939 is what
    // that cost. The answer is per section now, and the server's.
    expect(render(MANAGING, node)).toContain("<button");
    expect(
      render(
        MANAGING,
        <DeleteButton
          domain="documents"
          onConfirm={() => {}}
          title="Delete?"
          description="Gone."
        />,
      ),
    ).toBe("");
    // `null`: the row's delete route resolves the caller (custom metrics).
    expect(
      render(
        MANAGING,
        <DeleteButton
          domain={null}
          onConfirm={() => {}}
          title="Delete?"
          description="Gone."
        />,
      ),
    ).toBe("");
  });
});

describe("row delete inside a managed profile", () => {
  it("offers a guardian the vault's row delete as well (#1403)", () => {
    const vault = (
      <DeleteButton
        domain="documents"
        onConfirm={() => {}}
        title="Delete?"
        description="Gone."
      />
    );
    expect(render(GUARDING, vault)).toContain("<button");
    // The same grant level on an adult's record still withholds it.
    expect(render(MANAGING, vault)).toBe("");
    // A delete outside every section takes the owner rule (#1615): the
    // guardian holds the owner's rights, an adult's MANAGE delegate does not.
    const outsideSections = (
      <DeleteButton
        domain={null}
        onConfirm={() => {}}
        title="Delete?"
        description="Gone."
      />
    );
    expect(render(GUARDING, outsideSections)).toContain("<button");
    expect(render(MANAGING, outsideSections)).toBe("");
  });
});

describe("bulk selection bar", () => {
  const node = (
    <SelectionActionBar
      domain="mind"
      count={3}
      onClear={() => {}}
      onConfirmDelete={() => {}}
      isDeleting={false}
      confirmTitle="Delete 3?"
      confirmBody="Gone."
    />
  );

  it("renders in the caller's own record", () => {
    expect(render(OWN_RECORD, node)).toContain(
      'data-slot="selection-action-bar"',
    );
  });

  it("is absent inside somebody else's record below MANAGE", () => {
    expect(render(WRITABLE, node)).toBe("");
  });

  it("renders for a guardian in a section whose bulk route answers", () => {
    expect(render(MANAGING, node)).toContain(
      'data-slot="selection-action-bar"',
    );
  });
});

describe("marking a dose", () => {
  const node = (
    <MedicationIntakeActions intakeLoading={null} onRecordIntake={() => {}} />
  );

  it("is offered to a delegate who may write", () => {
    // The verb the delegation was written for: somebody looking after a
    // parent marks the morning dose taken.
    expect(render(WRITABLE, node)).toContain("<button");
  });

  it("is absent for a read-only delegate", () => {
    expect(render(READ_ONLY, node)).toBe("");
  });

  it("is offered in the caller's own record", () => {
    expect(render(OWN_RECORD, node)).toContain("<button");
  });
});

describe("the medication card menu", () => {
  const node = (
    <MedicationCardMenu onEdit={() => {}} onOpenHistory={() => {}} />
  );

  it("renders its trigger in the caller's own record", () => {
    expect(render(OWN_RECORD, node)).toContain("<button");
  });

  it("disappears for a delegate who may write but not manage", () => {
    // Editing and the history editor are owner work; nothing survives.
    expect(render(WRITABLE, node)).toBe("");
  });

  it("disappears entirely for a read-only delegate", () => {
    // Every item in it is owner work, so the trigger goes with them rather
    // than opening onto an empty sheet.
    expect(render(READ_ONLY, node)).toBe("");
  });
});

/* -------------------------------------------------------------------------- */
/* The ask card                                                               */
/* -------------------------------------------------------------------------- */

const ASKS: DailyAsk[] = [
  {
    kind: "coach_checkin",
    tier: "decision",
    itemKey: "coach_checkin:plan-1",
    title: "Still worth keeping?",
    body: null,
    subject: null,
    learnMore: null,
    actions: [
      {
        labelKey: "daily.action.answer",
        intent: "coach.checkin.adjust",
        href: "/coach?ask=plan-1",
      },
      {
        labelKey: "daily.action.later",
        intent: "ask.later:ask-later:2026-08-03:coach_checkin:plan-1",
      },
    ],
  },
  {
    kind: "preventive_care",
    tier: "due",
    itemKey: "preventive_care:2026-08-03",
    title: "Check-ups due",
    body: "Dental check-up",
    subject: null,
    learnMore: null,
    actions: [
      {
        labelKey: "daily.action.viewCheckups",
        intent: "checkup.view",
        href: "/checkups",
      },
    ],
  },
];

describe("the ask card's mutating affordances", () => {
  const node = <TodayAsks asks={ASKS} />;

  it("offers Later on the check-in in the caller's own record", () => {
    const html = render(OWN_RECORD, node);
    expect(html).toContain(">Later<");
    expect(html).toContain('href="/coach?ask=plan-1"');
    expect(html).toContain('href="/checkups"');
  });

  it("withholds it inside somebody else's record, at every level", () => {
    // Answering a coach check-in is not an admitted create, and it writes
    // through a route that resolves the CALLER — so a delegate tapping it
    // would file it against their own record if the route allowed it, and
    // gets a 403 because it does not. A MANAGE grant changes nothing here.
    for (const access of [READ_ONLY, WRITABLE, MANAGING]) {
      const html = render(access, node);
      expect(html).not.toContain(">Later<");
      // The card itself stays, with its navigation: reading what is due is
      // the point of opening somebody's record.
      expect(html).toContain('data-slot="today-asks"');
      expect(html).toContain('href="/checkups"');
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Vorsorge                                                                   */
/* -------------------------------------------------------------------------- */

const REMINDER: MeasurementReminder = {
  id: "rem-1",
  label: "Dental check-up",
  measurementType: null,
  intervalDays: 180,
  rrule: null,
  anchorDate: null,
  endsOn: null,
  origin: "VORSORGE",
  notifyHour: 9,
  location: null,
  nextDueAt: "2026-08-10T09:00:00.000Z",
  lastSatisfiedAt: null,
  snoozedUntil: null,
  lastSkippedAt: null,
  skipCount: 0,
  enabled: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("the Vorsorge summary's mark-done", () => {
  const node = <VorsorgeDashboardCard />;
  const seed = (client: QueryClient) =>
    client.setQueryData(queryKeys.measurementReminders(), [REMINDER]);

  it("is offered in the caller's own record", () => {
    const html = render(OWN_RECORD, node, seed);
    expect(html).toContain("Dental check-up");
    expect(html).toContain("Done");
  });

  it("is absent inside somebody else's record below MANAGE", () => {
    // `/checkups` already withheld this exact action; the dashboard summary
    // offering it was the inconsistency that showed nobody had asked.
    for (const access of [READ_ONLY, WRITABLE]) {
      const html = render(access, node, seed);
      expect(html).toContain("Dental check-up");
      expect(html).not.toContain("Done");
    }
  });

  it("is offered to a guardian: the satisfy route answers at MANAGE under measurements", () => {
    const html = render(MANAGING, node, seed);
    expect(html).toContain("Dental check-up");
    expect(html).toContain("Done");
  });
});

/* -------------------------------------------------------------------------- */
/* Documents on an illness episode                                            */
/* -------------------------------------------------------------------------- */

describe("linking a document to an illness episode", () => {
  const node = <EpisodeLinksCard episodeId="ep-1" related={[]} />;
  // Linking and uploading are the two entries of one "Link" menu: with
  // both offered the button opens a menu, with neither it is absent.
  const ADD = 'data-slot="episode-links-add"';
  const MENU = 'aria-haspopup="menu"';

  it("offers the link and the upload in the caller's own record", () => {
    const html = render(OWN_RECORD, node);
    expect(html).toContain(ADD);
    expect(html).toContain(">Link<");
    expect(html).toContain(MENU);
  });

  it("offers both to a managed profile's guardian (#1403)", () => {
    const html = render(GUARDING, node);
    expect(html).toContain(ADD);
    expect(html).toContain(MENU);
  });

  it("offers neither inside an adult's record, at every level", () => {
    // Both write through `POST /api/documents/inbound/bulk`, which the vault
    // gates on the same answer throughout — the episode side of the same link
    // had no gate at all, and the upload deep-linked to a page whose own
    // upload control is already withheld. The vault's writes admit a managed
    // profile's guardian only, so an adult's MANAGE grant is refused the same
    // way.
    for (const access of [READ_ONLY, WRITABLE, MANAGING]) {
      const html = render(access, node);
      expect(html).not.toContain(ADD);
      expect(html).not.toContain(">Link<");
      // The card itself stays — reading the episode's documents is a read.
      // v1.36.x — and the resolver agrees now. This line was true of the
      // intent and false of the route: the card's list query hit
      // `GET /api/documents/inbound`, which resolved the CALLER and 403'd, so
      // the card that "stays" rendered a query-error tile. That GET is
      // delegable; `sharing-surface-guard.test.ts` freezes it and
      // `sharing-delegable-routes.test.ts` drives it.
      expect(html).toContain('data-slot="episode-links-card"');
    }
  });
});

describe("the capture picker's kinds", () => {
  const ALL = ["measurement", "medication", "mood"] as const;

  /** The picker asks one question per kind, of that kind's own section. */
  const caps = writeCaps;
  const OWNER_CAPS = { inSharedRecord: false, canWriteDomain: () => true };
  const WRITER_CAPS = caps("write", null);
  const READER_CAPS = caps("read", null);
  // A guardian: every section with a delegated route answers at MANAGE.
  const GUARDIAN_CAPS = caps("manage", null);

  it("offers everything in the caller's own record", () => {
    expect(visibleCaptureKinds(OWNER_CAPS, [...ALL])).toEqual([
      "measurement",
      "medication",
      "mood",
    ]);
  });

  it("offers a delegate only what the delegation admits", () => {
    // A reading and a dose are admitted verbs. A mood entry is a MANAGE
    // create, and the server refuses it under a WRITE grant.
    expect(visibleCaptureKinds(WRITER_CAPS, [...ALL])).toEqual([
      "measurement",
      "medication",
    ]);
  });

  it("offers a guardian the mood entry too, because its route answers", () => {
    expect(visibleCaptureKinds(GUARDIAN_CAPS, [...ALL])).toEqual([
      "measurement",
      "medication",
      "mood",
    ]);
  });

  it("offers a read-only delegate nothing", () => {
    expect(visibleCaptureKinds(READER_CAPS, [...ALL])).toEqual([]);
  });

  it("offers a scoped WRITE delegate only the kinds its sections cover", () => {
    // The gap this closes. The coarse answer was the grant's LEVEL with no
    // scope term, so a labs-scoped WRITE grant read as true and the picker
    // offered a weight form and a dose the server refuses at
    // `grantCoversDomain`.
    expect(visibleCaptureKinds(caps("write", ["labs"]), [...ALL])).toEqual([]);
    expect(
      visibleCaptureKinds(caps("write", ["measurements"]), [...ALL]),
    ).toEqual(["measurement"]);
    expect(
      visibleCaptureKinds(caps("write", ["measurements", "medications"]), [
        ...ALL,
      ]),
    ).toEqual(["measurement", "medication"]);
  });

  it("offers a documents-scoped WRITE delegate nothing at all", () => {
    // The worst case: the vault takes no delegated write at any level, so the
    // grant's writable list is empty while `canWrite` still answers true.
    expect(visibleCaptureKinds(caps("write", ["documents"]), [...ALL])).toEqual(
      [],
    );
  });

  it("offers a workout in the caller's own record, gated by the workouts module", () => {
    expect(visibleCaptureKinds(OWNER_CAPS, ["workout"])).toEqual(["workout"]);
    expect(
      visibleCaptureKinds(OWNER_CAPS, ["workout"], { workouts: false }),
    ).toEqual([]);
    expect(
      visibleCaptureKinds(OWNER_CAPS, ["workout"], { mood: false }),
    ).toEqual(["workout"]);
  });

  it("never offers a delegate a workout, at any level or scope", () => {
    // The batch ingest resolves the caller (`requireAuth`), so no grant
    // reaches it: a measurements-scoped MANAGE grant is refused the same way.
    for (const delegate of [
      WRITER_CAPS,
      READER_CAPS,
      GUARDIAN_CAPS,
      caps("manage", ["measurements"]),
    ]) {
      expect(visibleCaptureKinds(delegate, ["workout"])).toEqual([]);
    }
  });

  it("offers a scoped MANAGE delegate the mood entry only with the mind section", () => {
    expect(visibleCaptureKinds(caps("manage", ["mind"]), [...ALL])).toEqual([
      "mood",
    ]);
    expect(visibleCaptureKinds(caps("manage", ["labs"]), [...ALL])).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* The dose-history ledger's row actions                                      */
/* -------------------------------------------------------------------------- */

describe("marking a dose from the dose history", () => {
  const row = {
    kind: "slot" as const,
    at: "2026-08-04T07:00:00.000Z",
    timeOfDay: "07:00",
    status: "upcoming" as const,
    intake: null,
  };
  const dose = { row, title: "Tue, 4 Aug, 07:00", onOpenDay: () => {} };
  const node = (
    <div>
      <LedgerDoseRow dose={dose} onOpen={() => {}} />
      <LedgerDoseActions
        dose={dose}
        marking={null}
        onDone={() => {}}
        handlers={{
          onMark: () => {},
          onToggleSkipped: () => {},
          onEdit: () => {},
          onDelete: () => {},
          onPin: () => {},
          onUnpin: () => {},
        }}
      />
    </div>
  );

  it("offers the owner take, skip and opening the day in the dose's sheet", () => {
    const html = render(OWN_RECORD, node);
    expect(html).toContain('data-slot="ledger-mark-taken"');
    expect(html).toContain('data-slot="ledger-mark-skipped"');
    expect(html).toContain('data-slot="ledger-open-day"');
  });

  it("offers a write delegate BOTH markings, and nothing the owner keeps", () => {
    // Taken and skipped are one admitted verb, not two: the medication card
    // has always offered the pair. Opening the day, editing, re-attributing
    // and deleting stay the owner's.
    const html = render(WRITABLE, node);
    expect(html).toContain('data-slot="ledger-mark-taken"');
    expect(html).toContain('data-slot="ledger-mark-skipped"');
    expect(html).not.toContain('data-slot="ledger-open-day"');
  });

  it("offers a read-only delegate neither", () => {
    const html = render(READ_ONLY, node);
    expect(html).not.toContain('data-slot="ledger-mark-taken"');
    expect(html).not.toContain('data-slot="ledger-mark-skipped"');
    expect(html).not.toContain('data-slot="ledger-dose-actions"');
    // The row itself stays: reading the history is a read.
    expect(html).toContain('data-slot="ledger-row"');
  });
});

/* -------------------------------------------------------------------------- */
/* The first-paint window                                                     */
/* -------------------------------------------------------------------------- */

describe("a form opened before the record answered", () => {
  /**
   * The gap both capture surfaces had. `resolveRecordCapabilities(undefined)`
   * reads as the caller's own record until `/api/auth/me` settles, and the
   * switch flow ends in a hard reload that wipes the persisted cache — so the
   * window is widest exactly when a delegate arrives. Both surfaces gated the
   * CHOOSER at tap time and never asked again, which left the form standing
   * once the answer landed.
   *
   * These assert the re-derivation, which is what closes it. What they cannot
   * assert is the render, because there is no click here: the SSR note at the
   * top of the file applies.
   */
  it("withdraws a capture form the shrunken offer no longer holds", () => {
    // The chooser offered three; the answer arrives and offers two.
    expect(admittedCaptureKind("mood", ["measurement", "medication"])).toBe(
      null,
    );
    // …and leaves an admitted one exactly where it was.
    expect(
      admittedCaptureKind("medication", ["measurement", "medication"]),
    ).toBe("medication");
    expect(admittedCaptureKind(null, ["measurement"])).toBe(null);
  });

  it("withdraws a dashboard quick-entry sheet the delegation does not admit", () => {
    const DELEGATE = writeCaps("write", null);
    expect(admittedQuickEntry("mood", DELEGATE)).toBe(null);
    expect(admittedQuickEntry("measurement", DELEGATE)).toBe("measurement");
    expect(admittedQuickEntry("medicationIntake", DELEGATE)).toBe(
      "medicationIntake",
    );
  });

  it("withdraws the workout sheet in any shared record, and keeps it in one's own", () => {
    for (const level of ["read", "write", "manage"] as const) {
      expect(admittedQuickEntry("workout", writeCaps(level, null)), level).toBe(
        null,
      );
    }
    expect(
      admittedQuickEntry("workout", {
        inSharedRecord: false,
        canWriteDomain: () => true,
      }),
    ).toBe("workout");
  });

  it("keeps the mood sheet for a guardian, whose mind routes answer at MANAGE", () => {
    expect(admittedQuickEntry("mood", writeCaps("manage", null))).toBe("mood");
  });

  it("withdraws a sheet whose section the grant's scope leaves out", () => {
    const LABS_ONLY = writeCaps("write", ["labs"]);
    for (const sheet of ["measurement", "mood", "medicationIntake"] as const) {
      expect(admittedQuickEntry(sheet, LABS_ONLY), sheet).toBe(null);
    }
  });

  it("withdraws every quick-entry sheet from a read-only delegate", () => {
    const READER = writeCaps("read", null);
    for (const sheet of ["measurement", "mood", "medicationIntake"] as const) {
      expect(admittedQuickEntry(sheet, READER), sheet).toBe(null);
    }
  });

  it("leaves the owner's own sheets alone", () => {
    const OWNER_CAPS = { inSharedRecord: false, canWriteDomain: () => true };
    for (const sheet of ["measurement", "mood", "medicationIntake"] as const) {
      expect(admittedQuickEntry(sheet, OWNER_CAPS), sheet).toBe(sheet);
    }
    expect(admittedQuickEntry(null, OWNER_CAPS)).toBe(null);
  });
});

/* -------------------------------------------------------------------------- */
/* The immunization log                                                       */
/* -------------------------------------------------------------------------- */

describe("the immunization log's add, edit and delete", () => {
  const DOSE = {
    id: "dose-1",
    occurredAt: "2026-03-01T00:00:00.000Z",
    antigenSlug: null,
    vaccineName: "Tetanus",
    doseNumber: null,
    seriesDoses: null,
    lotNumber: null,
    site: null,
    catalogEntry: null,
    series: [],
    practitioner: null,
    encounter: null,
    reminderId: null,
    note: null,
    createdAt: "2026-03-01T00:00:00.000Z",
    updatedAt: "2026-03-01T00:00:00.000Z",
  };

  const seedList = (client: QueryClient) => {
    client.setQueryData(queryKeys.vaccinationList(null), {
      vaccinations: [DOSE],
    });
  };

  /** The row carries the edit affordance only while it opens something. */
  const rowIsTappable = (html: string) =>
    html.includes('data-slot-open="vaccination-row-open"');

  it("offers all three in the caller's own record", () => {
    const html = render(OWN_RECORD, <VaccinationsView />, seedList);
    expect(html).toContain('data-slot="vaccination-add"');
    // The row opens the edit sheet, which is where the delete lives.
    expect(rowIsTappable(html)).toBe(true);
  });

  it("offers a read-only delegate none of them", () => {
    // `POST /api/vaccinations` is WRITE and everything else is MANAGE, so a
    // READ delegate was being shown three controls and refused by all three.
    const html = render(
      grant("read", ["profile"]),
      <VaccinationsView />,
      seedList,
    );
    expect(html).not.toContain('data-slot="vaccination-add"');
    expect(rowIsTappable(html)).toBe(false);
  });

  it("offers a WRITE delegate the add and not the row", () => {
    const html = render(
      grant("write", ["profile"]),
      <VaccinationsView />,
      seedList,
    );
    expect(html).toContain('data-slot="vaccination-add"');
    expect(rowIsTappable(html), "editing and deleting a dose are MANAGE").toBe(
      false,
    );
  });

  it("offers a MANAGE delegate holding the section both", () => {
    const html = render(
      grant("manage", ["profile"]),
      <VaccinationsView />,
      seedList,
    );
    expect(html).toContain('data-slot="vaccination-add"');
    expect(rowIsTappable(html)).toBe(true);
  });

  it("offers a MANAGE delegate outside the section neither", () => {
    // The page is presentable to a `profile` grant; a grant scoped elsewhere
    // that still lands on the URL gets a log it can read and nothing else.
    const html = render(
      grant("manage", ["labs"]),
      <VaccinationsView />,
      seedList,
    );
    expect(html).not.toContain('data-slot="vaccination-add"');
    expect(rowIsTappable(html)).toBe(false);
  });

  it("offers the empty state's add on the same rule", () => {
    const seedEmpty = (client: QueryClient) => {
      client.setQueryData(queryKeys.vaccinationList(null), {
        vaccinations: [],
      });
    };
    expect(render(OWN_RECORD, <VaccinationsView />, seedEmpty)).toContain(
      'data-slot="vaccination-add-empty"',
    );
    expect(
      render(grant("read", ["profile"]), <VaccinationsView />, seedEmpty),
    ).not.toContain('data-slot="vaccination-add-empty"');
  });
});

/* -------------------------------------------------------------------------- */
/* The visits list                                                            */
/* -------------------------------------------------------------------------- */

describe("a visit row's edit sheet", () => {
  const VISIT: EncounterDTO = {
    id: "visit-1",
    occurredAt: "2026-08-01T09:00:00.000Z",
    status: "DONE",
    kind: "ROUTINE",
    practitioner: null,
    reason: null,
    outcome: null,
    bodySite: null,
    laterality: null,
    reminderNextDueAt: null,
    createdAt: "2026-08-01T09:00:00.000Z",
    updatedAt: "2026-08-01T09:00:00.000Z",
  };

  const seedList = (client: QueryClient) => {
    client.setQueryData(
      queryKeys.encounterList(null, null, undefined, undefined),
      {
        upcoming: [],
        past: [VISIT],
      },
    );
  };

  /** The row's content is a button only while it opens something. */
  const rowIsTappable = (html: string) =>
    html.includes('data-slot="visit-card-open"');

  it("opens for the owner", () => {
    expect(rowIsTappable(render(OWN_RECORD, <VisitsSection />, seedList))).toBe(
      true,
    );
  });

  it("does not open for a READ or a WRITE delegate", () => {
    // The add button was the only thing asked, and it asks the right question
    // — `POST /api/encounters` is WRITE. The row underneath opens a sheet
    // whose Save is `PATCH` and whose Delete is `DELETE`, both MANAGE.
    for (const level of ["read", "write"] as const) {
      const html = render(
        grant(level, ["profile"]),
        <VisitsSection />,
        seedList,
      );
      expect(html, `${level} still sees the row`).toContain(
        'data-slot="visit-card"',
      );
      expect(rowIsTappable(html), `${level} may open the sheet`).toBe(false);
    }
  });

  it("keeps the add button for a WRITE delegate", () => {
    // The two answers are different questions and must not collapse into one.
    // With visits on the page the add is the page header's (its rule is
    // `careAddKinds`); the section's own stands in its empty state.
    const seedEmpty = (client: QueryClient) => {
      client.setQueryData(
        queryKeys.encounterList(null, null, undefined, undefined),
        { upcoming: [], past: [] },
      );
    };
    expect(
      render(grant("write", ["profile"]), <VisitsSection />, seedEmpty),
    ).toContain('data-slot="visits-add"');
    expect(
      render(grant("read", ["profile"]), <VisitsSection />, seedEmpty),
    ).not.toContain('data-slot="visits-add"');
  });

  it("opens for a MANAGE delegate holding the section, and not one outside it", () => {
    expect(
      rowIsTappable(
        render(grant("manage", ["profile"]), <VisitsSection />, seedList),
      ),
    ).toBe(true);
    expect(
      rowIsTappable(
        render(grant("manage", ["labs"]), <VisitsSection />, seedList),
      ),
    ).toBe(false);
  });
});
