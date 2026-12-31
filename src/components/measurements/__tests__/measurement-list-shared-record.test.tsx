/**
 * The empty list in somebody else's record says that only its owner can edit
 * and delete, and says it to nobody who can: a guardian's banner states the
 * opposite, and the row controls are there for them.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { delegatedDomains } from "@/lib/sharing/domain-write-support";

const access = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/measurements",
  useSearchParams: () => new URLSearchParams(""),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: { measurements: [], meta: { total: 0 } },
    isLoading: false,
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      id: "u1",
      username: "testuser",
      role: "USER",
      accountAccess: access.value,
    },
    isAuthenticated: true,
    isLoading: false,
  }),
}));

import { I18nProvider } from "@/lib/i18n/context";
import { MeasurementList } from "../measurement-list";

function renderAs(
  level: "write" | "manage",
  recordKind: "shared" | "managed",
): string {
  const active = {
    accountId: "acct-owner",
    username: "owner",
    displayName: "Owner",
    fullName: null,
    access: "write",
    level,
    sections: null,
    recordKind,
    canWrite: true,
    writableDomains: delegatedDomains(level, null, "write"),
    manageableDomains: delegatedDomains(level, null, "manage"),
  };
  access.value = { accounts: [active], active, canSwitch: true };
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <MeasurementList />
    </I18nProvider>,
  );
}

const NOTE = 'data-slot="delegate-add-only-note"';

describe("the add-only note under an empty measurement list", () => {
  it("is said to a delegate who may add but not change", () => {
    expect(renderAs("write", "shared")).toContain(NOTE);
  });

  it("is not said to anybody who may change and delete", () => {
    expect(renderAs("manage", "shared")).not.toContain(NOTE);
    expect(renderAs("manage", "managed")).not.toContain(NOTE);
  });
});
