import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  __resetRecordScopeForTests,
  getRecordScope,
} from "@/lib/query-keys/record-scope";

const apiGet = vi.fn();
const apiPut = vi.fn();

vi.mock("@/lib/api/api-fetch", () => ({
  apiGet: (...args: unknown[]) => apiGet(...args),
  apiPut: (...args: unknown[]) => apiPut(...args),
  apiFetchRaw: vi.fn(),
  ApiError: class ApiError extends Error {},
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import { toAccountSeed } from "@/lib/auth/account-seed";
import {
  __resetRecordFenceForTests,
  currentRecordFenceState,
} from "@/lib/api/record-fence";
import {
  __resetRecordSessionTransitionForTests,
  holdForRecordSessionReconcile,
} from "@/lib/query-keys/record-session-transition";
import {
  adoptMePayload,
  fetchMe,
  NO_ACCOUNT_ACCESS,
  type MePayload,
} from "../use-auth";

const response = {
  id: "delegate",
  username: "delegate",
  role: "USER",
  timezone: "Europe/Berlin",
};

const canonicalEntry = {
  accountId: "record-a",
  username: "record-a",
  displayName: "Record A",
  fullName: null,
  access: "read",
  level: "read",
  recordKind: "shared",
  sections: ["labs"],
  canWrite: false,
  writableDomains: [],
  manageableDomains: [],
};

beforeEach(() => {
  apiGet.mockReset();
  apiPut.mockReset();
  __resetRecordScopeForTests();
  __resetRecordFenceForTests();
  __resetRecordSessionTransitionForTests();
});

describe("adoptMePayload on the server render", () => {
  it("paints the exact date format from the account seed", () => {
    const seed = toAccountSeed({
      ...response,
      dateFormat: "DMY",
      dateFormatExact: "DMY_SLASH",
    });
    expect(adoptMePayload(seed, { apply: false }).dateFormat).toBe("DMY_SLASH");
  });

  it("resolves the same account without touching browser state", () => {
    // Through JSON, as the layout hands it over.
    const published: MePayload = JSON.parse(
      JSON.stringify({
        ...response,
        accountAccess: {
          accounts: [canonicalEntry],
          active: canonicalEntry,
          recordKind: "shared",
          canSwitch: true,
        },
        recordSession: { epoch: 3, scope: "record-a" },
      }),
    );

    const user = adoptMePayload(published, { apply: false });

    // The value the shell renders from is the browser's.
    expect(user.accountAccessStatus).toBe("valid");
    expect(user.accountAccess?.active).toEqual(canonicalEntry);
    // None of it was applied: the record scope and the fence context are
    // module state, which on the server every request shares.
    expect(getRecordScope()).toBeNull();
    expect(currentRecordFenceState()).toBeNull();

    // Applied, the same payload sets both.
    adoptMePayload(published);
    expect(getRecordScope()).toBe("record-a");
    expect(currentRecordFenceState()).toEqual({ epoch: 3, scope: "record-a" });
  });
});

describe("a profile without a usable zone (#2279)", () => {
  const device = Intl.DateTimeFormat().resolvedOptions().timeZone;

  it("takes the device's zone before the account reaches a form", async () => {
    apiGet.mockResolvedValue({ ...response, timezoneSet: false });
    apiPut.mockResolvedValue({ timezone: device });
    const user = await fetchMe();
    expect(apiPut).toHaveBeenCalledExactlyOnceWith(
      "/api/auth/me/timezone",
      {
        timezone: device,
        onlyIfUnset: true,
        // The account waits for this write, so it gives up by itself.
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(user.timezone).toBe(device);
  });

  it("offers no zone the device does not know itself", async () => {
    const real = Intl.DateTimeFormat.prototype.resolvedOptions;
    const spy = vi
      .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
      .mockImplementation(function (this: Intl.DateTimeFormat) {
        return { ...real.call(this), timeZone: "Etc/Unknown" };
      });
    apiGet.mockResolvedValue({ ...response, timezoneSet: false });
    const user = await fetchMe();
    spy.mockRestore();
    expect(apiPut).not.toHaveBeenCalled();
    expect(user.timezone).toBe("Europe/Berlin");
  });

  it("drops the answer when another record was opened during the write", async () => {
    apiGet
      .mockResolvedValueOnce({ ...response, timezoneSet: false })
      .mockResolvedValue({ ...response, id: "after", timezoneSet: true });
    apiPut.mockImplementation(async () => {
      holdForRecordSessionReconcile();
      return { timezone: device };
    });
    const user = await fetchMe();
    expect(user.id).toBe("after");
    expect(user.timezone).toBe("Europe/Berlin");
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it("keeps the server's stand-in when the write fails", async () => {
    apiGet.mockResolvedValue({ ...response, timezoneSet: false });
    apiPut.mockRejectedValue(new Error("offline"));
    expect((await fetchMe()).timezone).toBe("Europe/Berlin");
  });

  it("writes nothing over a set zone, for an older server, or in another record", async () => {
    const inside = {
      accounts: [canonicalEntry],
      active: canonicalEntry,
      recordKind: "shared",
      canSwitch: true,
    };
    for (const published of [
      { ...response, timezoneSet: true },
      response,
      { ...response, timezoneSet: false, accountAccess: inside },
    ]) {
      apiGet.mockResolvedValue(published);
      expect((await fetchMe()).timezone).toBe("Europe/Berlin");
    }
    expect(apiPut).not.toHaveBeenCalled();
  });
});

describe("fetchMe account-access resolution", () => {
  it("keeps a genuinely absent block compatible with an older server", async () => {
    apiGet.mockResolvedValue(response);

    const user = await fetchMe();

    expect(user.accountAccessStatus).toBe("absent");
    expect(user.accountAccess).toEqual(NO_ACCOUNT_ACCESS);
    expect(getRecordScope()).toBeNull();
    expect(getRecordScope()).toBeNull();
  });

  it("uses a valid published block as the active record scope", async () => {
    apiGet.mockResolvedValue({
      ...response,
      accountAccess: {
        accounts: [canonicalEntry],
        active: canonicalEntry,
        recordKind: "shared",
        canSwitch: true,
      },
    });

    const user = await fetchMe();

    expect(user.accountAccessStatus).toBe("valid");
    expect(user.accountAccess?.active).toEqual(canonicalEntry);
    expect(getRecordScope()).toBe("record-a");
  });

  it.each([
    ["an explicitly undefined block", undefined],
    ["a null block", null],
    [
      "a divergent active entry",
      {
        accounts: [canonicalEntry],
        active: {
          ...canonicalEntry,
          access: "write",
          level: "write",
          canWrite: true,
        },
        recordKind: "shared",
        canSwitch: true,
      },
    ],
  ])(
    "refuses %s without restoring an owner cache scope",
    async (_name, block) => {
      apiGet.mockResolvedValue({ ...response, accountAccess: block });

      const user = await fetchMe();

      expect(user.accountAccessStatus).toBe("invalid");
      expect(user.accountAccess).toEqual(NO_ACCOUNT_ACCESS);
      expect(getRecordScope()).not.toBeNull();
      expect(getRecordScope()).not.toBeNull();
    },
  );
});
