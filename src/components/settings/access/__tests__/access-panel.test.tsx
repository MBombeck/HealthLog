/**
 * The shared-access panel: what each row says, and what the activity view
 * admits about itself.
 *
 * SSR renders of the real cards with the reads stubbed at the hook boundary,
 * so what is asserted is the paint. The mutations (revoke, renounce, accept)
 * are proven where they can be: their invalidation contract in
 * `src/lib/queries/__tests__/account-grants-invalidation.test.ts`, their
 * confirmation gates in `src/__tests__/destructive-control-guard.test.ts`, and
 * the end-to-end click in `e2e/account-sharing.spec.ts`.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import type {
  GrantList,
  GrantRow,
  RecordActivity,
} from "@/lib/queries/use-account-grants";

const grantsRef: { value: GrantList } = { value: grantList() };
/**
 * A grant payload, with the audit window every real one carries.
 *
 * v1.37.0 — `retentionDays` rides `GET /api/account/grants` so the revoke
 * dialog can state how long attribution survives without waiting on a second
 * request. A fixture that omitted it would be describing a payload the server
 * cannot send.
 */
function grantList(partial: Partial<GrantList> = {}): GrantList {
  return { given: [], received: [], retentionDays: 365, ...partial };
}

const activityRef: {
  value: (RecordActivity & { cap: ListCap | null }) | undefined;
} = { value: undefined };

vi.mock("@/lib/queries/use-account-grants", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/queries/use-account-grants")>();
  return {
    ...actual,
    useAccountGrants: () => ({
      data: grantsRef.value,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    }),
    useRecordActivity: () => ({
      data: activityRef.value,
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    }),
    useRevokeGrant: () => ({ mutate: vi.fn(), isPending: false }),
    useRenounceGrant: () => ({ mutate: vi.fn(), isPending: false }),
    useAcceptGrant: () => ({ mutate: vi.fn(), isPending: false }),
  };
});

vi.mock("@/components/ui/row-menu", () => import("./open-overlays"));
vi.mock("@/components/ui/dropdown-menu", () => import("./open-overlays"));

vi.mock("@/hooks/use-account-switch", () => ({
  useAccountSwitch: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { GrantsGivenCard } from "../grants-given-card";
import { GrantsReceivedCard } from "../grants-received-card";
import {
  AccessHistory,
  EndedGrants,
  RecordActivityList,
} from "../access-history";
import { GrantDetails, GrantHistoryRow, isOpenGrant } from "../grant-row";
import type { ListCap } from "@/lib/api/list-cap-shape";

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">{node}</I18nProvider>,
  );
}

const BASE: GrantRow = {
  id: "g1",
  account: { id: "acct-1", username: "housemate", displayName: "Jo" },
  access: "READ",
  scope: null,
  state: "ACTIVE",
  invitedAt: "2026-01-02T10:00:00.000Z",
  acceptedAt: "2026-01-02T11:00:00.000Z",
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  revokedBy: null,
};

const ACTIVITY_ONE = [
  {
    id: "a0",
    actor: { id: "acct-1", username: "housemate", displayName: "Jo" },
    action: "sharing.record.accessed",
    accesses: 1,
    createdAt: "2026-02-03T08:00:00.000Z",
  },
];

describe("who can open my record", () => {
  it("still offers the invitation when nobody can", () => {
    grantsRef.value = grantList();
    const html = render(<GrantsGivenCard />);
    expect(html).toContain('data-slot="grant-invite-open"');
    expect(html).not.toContain('data-slot="grant-row"');
  });

  it("renders the state the server resolved, not one it worked out", () => {
    // Every row carries a `state` the request resolver's own predicate
    // produced. A panel that compared `expiresAt` to the clock would be a
    // second opinion about somebody's access to a health record, and the two
    // would disagree first in the dangerous direction. So the fixture's dates
    // contradict its states on purpose.
    grantsRef.value = grantList({
      given: [
        {
          ...BASE,
          id: "a",
          state: "ACTIVE",
          expiresAt: "2020-01-03T00:00:00.000Z",
        },
        { ...BASE, id: "p", state: "PENDING", acceptedAt: null },
        {
          ...BASE,
          id: "e",
          state: "EXPIRED",
          expiresAt: "2099-01-03T00:00:00.000Z",
        },
      ],
    });
    const open = render(<GrantsGivenCard />);
    expect(open).toContain('data-grant-state="ACTIVE"');
    expect(open).toContain('data-grant-state="PENDING"');
    expect(open).not.toContain('data-grant-state="EXPIRED"');

    // What is over stands in the history, whole.
    const ended = render(
      <EndedGrants
        title="Ended"
        side="given"
        grants={grantsRef.value.given.filter((g) => !isOpenGrant(g))}
      />,
    );
    expect(ended).toContain('data-grant-state="EXPIRED"');
    expect(ended).toContain("Lapsed");
    expect(ended).not.toContain('data-grant-state="ACTIVE"');
  });

  it("keeps an ended grant in the history, with who ended it", () => {
    // The row IS the consent record. "Who had access, from when to when, and
    // who ended it" is the question the history answers, and one that dropped
    // a date could not answer it.
    const html = render(
      <GrantHistoryRow
        side="given"
        grant={{
          ...BASE,
          state: "REVOKED",
          lastUsedAt: "2026-01-20T09:00:00.000Z",
          revokedAt: "2026-02-01T09:00:00.000Z",
          revokedBy: "GRANTOR",
        }}
      />,
    );
    expect(html).toContain('data-grant-state="REVOKED"');
    for (const fact of ["Invited", "Accepted", "Last opened", "You ended it"]) {
      expect(html, fact).toContain(fact);
    }
  });

  it("distinguishes a withdrawal from a handover", () => {
    // Two facts, one column. A trail that conflated them would misread an
    // ordinary handover as a falling-out.
    const html = render(
      <GrantHistoryRow
        side="given"
        grant={{
          ...BASE,
          state: "REVOKED",
          revokedAt: "2026-02-01T09:00:00.000Z",
          revokedBy: "GRANTEE",
        }}
      />,
    );
    expect(html).toContain("Handed back");
    expect(html).not.toContain("You ended it");
  });

  it("calls an invitation that was turned down declined", () => {
    const html = render(
      <GrantHistoryRow
        side="given"
        grant={{
          ...BASE,
          state: "REVOKED",
          acceptedAt: null,
          revokedAt: "2026-02-01T09:00:00.000Z",
          revokedBy: "GRANTEE",
        }}
      />,
    );
    expect(html).toContain("Declined");
    expect(html).not.toContain("Handed back");
  });

  it("offers no way to end a grant that has already ended", () => {
    grantsRef.value = grantList({
      given: [{ ...BASE, state: "REVOKED", revokedAt: "2026-02-01T09:00:00Z" }],
    });
    expect(
      render(
        <EndedGrants
          title="Ended"
          side="given"
          grants={grantsRef.value.given.filter((g) => !isOpenGrant(g))}
        />,
      ),
    ).not.toContain('data-testid="grant-revoke"');
    expect(render(<GrantsGivenCard />)).not.toContain(
      'data-testid="grant-revoke"',
    );

    grantsRef.value = grantList({ given: [BASE] });
    expect(render(<GrantsGivenCard />)).toContain('data-testid="grant-revoke"');
  });

  it("says one further fact on the row and every one in the details", () => {
    const grant: GrantRow = {
      ...BASE,
      scope: ["labs"],
      expiresAt: "2026-06-01T00:00:00.000Z",
      lastUsedAt: "2026-02-03T08:00:00.000Z",
    };
    grantsRef.value = grantList({ given: [grant] });
    const row = render(<GrantsGivenCard />);
    expect(row.match(/data-slot="grant-row-fact"/g)).toHaveLength(1);
    expect(row).not.toContain("Lapses");
    expect(row).toContain('data-slot="grant-details-open"');

    const details = render(<GrantDetails grant={grant} side="given" />);
    for (const fact of [
      "Lab",
      "Invited",
      "Accepted",
      "Last opened",
      "Lapses",
    ]) {
      expect(details, fact).toContain(fact);
    }
  });

  it("says a live grant has never been used rather than leaving a blank", () => {
    grantsRef.value = grantList({ given: [{ ...BASE, lastUsedAt: null }] });
    const html = render(<GrantsGivenCard />);
    expect(html).toContain("never");
  });
});

describe("records I can open", () => {
  it("offers the two answers to an invitation and nothing else", () => {
    grantsRef.value = grantList({
      given: [],
      received: [{ ...BASE, state: "PENDING", acceptedAt: null }],
    });
    const html = render(<GrantsReceivedCard managedIds={[]} />);
    expect(html).toContain('data-slot="grant-accept"');
    expect(html).toContain('data-slot="grant-decline"');
    // Nothing to open and nothing to hand back: an invitation confers nothing.
    expect(html).not.toContain('data-slot="grant-open"');
    expect(html).not.toContain('data-testid="grant-revoke"');
  });

  it("offers opening and handing back once it is active", () => {
    grantsRef.value = grantList({ received: [BASE] });
    const html = render(<GrantsReceivedCard managedIds={[]} />);
    expect(html).toContain('data-slot="grant-open"');
    expect(html).toContain('data-account-id="acct-1"');
    expect(html).toContain('data-testid="grant-revoke"');
    expect(html).not.toContain('data-slot="grant-accept"');
  });
});

describe("the history", () => {
  it("shows no row while nothing is over and nobody opened the record", () => {
    grantsRef.value = grantList({ given: [BASE] });
    activityRef.value = { entries: [], retentionDays: 90, cap: null };
    expect(render(<AccessHistory />)).toBe("");
  });

  it("is one row, reachable by the address the old card had", () => {
    grantsRef.value = grantList({ given: [BASE] });
    activityRef.value = { entries: ACTIVITY_ONE, retentionDays: 90, cap: null };
    const html = render(<AccessHistory />);
    expect(html).toContain('data-slot="access-history-open"');
    expect(html).toContain('id="record-activity"');
  });
});

describe("a managed profile among the records I can open", () => {
  it("stands in its own card and not twice on the page", () => {
    grantsRef.value = grantList({
      received: [BASE, { ...BASE, id: "g2", state: "PENDING" }],
    });
    const html = render(<GrantsReceivedCard managedIds={["acct-1"]} />);
    expect(html).not.toContain('data-grant-id="g1"');
    // An invitation still has to be answered somewhere.
    expect(html).toContain('data-grant-id="g2"');
  });
});

describe("when my record was opened", () => {
  it("renders no card before anyone opened the record", () => {
    activityRef.value = { entries: [], retentionDays: 90, cap: null };
    expect(render(<RecordActivityList />)).toBe("");
  });

  it("leaves the retention window to Privacy > Retention", () => {
    activityRef.value = { entries: ACTIVITY_ONE, retentionDays: 90, cap: null };
    const html = render(<RecordActivityList />);
    expect(html).not.toContain('data-slot="record-activity-retention"');
    expect(html).not.toContain("last 90 days");
  });

  it("says when the list is the most recent rows rather than all of them", () => {
    // The completeness claim. The row cap bounds how many, and a list that stopped at its ceiling in silence
    // let the oldest visible line read as the beginning.
    activityRef.value = {
      entries: ACTIVITY_ONE,
      retentionDays: 365,
      cap: { truncated: true, limit: 100 },
    };
    const capped = render(<RecordActivityList />);
    expect(capped).toContain('data-slot="list-cap-notice"');
    expect(capped).toContain("Showing the latest 100");

    // And it is not an unconditional hedge: a caveat that is always on is one
    // people learn to skip, which would cost the sentence its meaning on the
    // one screen where it is true.
    activityRef.value = {
      entries: ACTIVITY_ONE,
      retentionDays: 365,
      cap: null,
    };
    const whole = render(<RecordActivityList />);
    expect(whole).not.toContain('data-slot="list-cap-notice"');
  });

  it("counts the openings rather than listing them one by one", () => {
    activityRef.value = {
      retentionDays: 365,
      cap: null,
      entries: [
        {
          id: "a1",
          actor: { id: "acct-1", username: "housemate", displayName: "Jo" },
          action: "sharing.record.accessed",
          accesses: 40,
          createdAt: "2026-02-03T08:00:00.000Z",
        },
      ],
    };
    const html = render(<RecordActivityList />);
    expect(html).toContain('data-slot="record-activity-row"');
    expect(html).toContain("Jo");
    expect(html).toContain("40");
  });

  it("names a deleted account as one", () => {
    // The actor column is deliberately not a foreign key, so the id outlives
    // the person. Rendering nothing would read as though the owner had done
    // it themselves.
    activityRef.value = {
      retentionDays: 365,
      cap: null,
      entries: [
        {
          id: "a2",
          actor: null,
          action: "sharing.record.accessed",
          accesses: 3,
          createdAt: "2026-02-03T08:00:00.000Z",
        },
      ],
    };
    const html = render(<RecordActivityList />);
    expect(html).toContain("A deleted account");
  });
});

describe("grant lists at their ceiling", () => {
  it("say so under the list, and only when the server cut it", () => {
    grantsRef.value = {
      ...grantList({ given: [BASE] }),
      cap: { truncated: true, limit: 100 },
    } as GrantList;
    expect(render(<GrantsGivenCard />)).toContain(
      'data-slot="list-cap-notice"',
    );
    grantsRef.value = grantList({ given: [BASE] });
    expect(render(<GrantsGivenCard />)).not.toContain(
      'data-slot="list-cap-notice"',
    );
  });
});
