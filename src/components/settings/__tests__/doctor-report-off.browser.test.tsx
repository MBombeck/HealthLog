/**
 * Turning the doctor report off while a share link is open asks first, for
 * the account's own switch and for a guardian's form, and nothing is ever
 * switched off by an answer that could not be had or came too late.
 */
import { QueryClient, onlineManager } from "@tanstack/react-query";
import { toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";

import { FailedMutationToaster } from "@/components/providers";
import { QUERY_CLIENT_DEFAULT_OPTIONS } from "@/lib/pwa/query-client-options";
import type { AccountAccessEntry } from "@/lib/sharing/account-access-view";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { authUser, renderWithApp } from "../../../../tests/browser/render";
import { ManagedRecordSettingsSection } from "../managed-record-settings-section";
import { ModuleSwitchCard } from "../module-switch";

const OWN = "/api/auth/me/modules";
const MANAGED = "/api/record-settings/modules";
const toggle = () => document.getElementById("module-toggle-doctorReport")!;
const dialog = () => document.querySelector('[role="alertdialog"]');
const settled = () => new Promise((resolve) => setTimeout(resolve, 150));

afterEach(() => {
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  toast.dismiss();
});

function stubOwn() {
  const api = stubFetch();
  api.on("GET", "/api/auth/me", {
    data: authUser({ modules: { doctorReport: false } }),
  });
  api.on("PATCH", OWN, { data: { modules: { doctorReport: false } } });
  return api;
}

const renderOwn = () =>
  renderWithApp(
    <>
      <FailedMutationToaster />
      <ModuleSwitchCard modules={["doctorReport"]} />
    </>,
    {
      queryClient: new QueryClient({
        defaultOptions: QUERY_CLIENT_DEFAULT_OPTIONS,
      }),
    },
  );

it("says it is offline and stays on, also once the connection is back", async () => {
  const api = stubOwn();
  api.on("GET", "/api/share-links", () => {
    if (!onlineManager.isOnline()) throw new TypeError("Failed to fetch");
    return { data: { shareLinks: [] } };
  });
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  onlineManager.setOnline(false);
  const said = vi.spyOn(toast, "error");
  await renderOwn();
  await expect.poll(toggle).toBeTruthy();

  toggle().click();
  await expect
    .poll(() => said.mock.calls.map(([message]) => message))
    .toContain(
      "Couldn't save, you're offline. Please try again once you're back online.",
    );
  expect(toggle().getAttribute("aria-busy")).toBeNull();

  onlineManager.setOnline(true);
  await settled();
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(api.calls("PATCH", OWN)).toHaveLength(0);
  expect(dialog()).toBeNull();
});

it("is busy while it looks for links, and a double tap writes and confirms once", async () => {
  const api = stubOwn();
  const links = api.deferred("GET", "/api/share-links");
  const confirmed = vi.spyOn(toast, "success");
  await renderOwn();
  await expect.poll(toggle).toBeTruthy();

  toggle().click();
  toggle().click();
  await expect.poll(() => toggle().getAttribute("aria-busy")).toBe("true");
  links.release({ data: { shareLinks: [] } });

  await expect.poll(() => toggle().getAttribute("aria-checked")).toBe("false");
  await settled();
  expect(api.calls("PATCH", OWN)).toHaveLength(1);
  expect(confirmed).toHaveBeenCalledTimes(1);
});

it("a double tap on any switch writes and confirms once", async () => {
  const api = stubOwn();
  api.on("GET", "/api/auth/me", {
    data: authUser({ modules: { mcp: false } }),
  });
  const confirmed = vi.spyOn(toast, "success");
  await renderWithApp(<ModuleSwitchCard modules={["mcp"]} />);
  const mcp = () => document.getElementById("module-toggle-mcp")!;
  await expect.poll(mcp).toBeTruthy();
  mcp().click();
  mcp().click();
  await expect.poll(() => mcp().getAttribute("aria-checked")).toBe("false");
  await settled();
  expect(api.calls("PATCH", OWN)).toHaveLength(1);
  expect(confirmed).toHaveBeenCalledTimes(1);
});

it("asks while a link is open", async () => {
  const api = stubOwn();
  api.on("GET", "/api/share-links", {
    data: { shareLinks: [{ active: false }, { active: true }] },
  });
  const { screen } = await renderOwn();
  await expect.poll(toggle).toBeTruthy();
  toggle().click();
  await expect.poll(dialog).toBeTruthy();
  expect(api.calls("PATCH", OWN)).toHaveLength(0);
  await screen.getByRole("button", { name: "Turn off" }).click();
  await expect.poll(() => api.calls("PATCH", OWN).length).toBe(1);
});

it("does nothing when the answer comes after the page was left", async () => {
  const api = stubOwn();
  const links = api.deferred("GET", "/api/share-links");
  const { screen } = await renderOwn();
  await expect.poll(toggle).toBeTruthy();
  toggle().click();
  await expect.poll(() => api.calls("GET", "/api/share-links").length).toBe(1);
  await screen.unmount();
  links.release({ data: { shareLinks: [] } });
  await settled();
  expect(api.calls("PATCH", OWN)).toHaveLength(0);
});

const active: AccountAccessEntry = {
  accountId: "profile",
  username: "profile",
  displayName: null,
  fullName: null,
  access: "write",
  level: "manage",
  recordKind: "managed",
  sections: null,
  canWrite: true,
  writableDomains: [],
  manageableDomains: [],
};

async function renderManaged(openShareLinks: boolean) {
  const api = stubFetch();
  const answer = {
    data: {
      recordId: "profile",
      family: "modules",
      settings: {
        modulePreferences: { doctorReport: true, nutrients: false },
        cycleTrackingEnabled: false,
        openShareLinks,
      },
    },
  };
  api.on("GET", MANAGED, answer).on("PATCH", MANAGED, answer);
  const { screen } = await renderWithApp(
    <ManagedRecordSettingsSection family="modules" />,
    {
      user: { accountAccess: { accounts: [active], active, canSwitch: true } },
    },
  );
  const report = () => document.getElementById("managed-switch-doctorReport");
  await expect.poll(report).toBeTruthy();
  return { api, screen, report };
}

it.each([true, false])(
  "a guardian is asked only while a link is open (%s)",
  async (open) => {
    const { api, screen, report } = await renderManaged(open);
    report()!.click();
    await screen.getByRole("button", { name: "Save" }).click();
    if (open) {
      await expect.poll(dialog).toBeTruthy();
      expect(api.calls("PATCH", MANAGED)).toHaveLength(0);
      await screen.getByRole("button", { name: "Turn off" }).click();
    }
    await expect.poll(() => api.calls("PATCH", MANAGED).length).toBe(1);
    expect(api.calls("PATCH", MANAGED)[0]!.body).toMatchObject({
      modulePreferences: { doctorReport: false },
    });
  },
);

it("a link to a switch opens its group in a managed profile", async () => {
  window.history.replaceState(null, "", "#module-nutrients");
  await renderManaged(false);
  const group = document
    .getElementById("module-nutrients")
    ?.closest<HTMLDetailsElement>("details");
  expect(group?.open).toBe(true);
});
