/**
 * Changing the password and signing out everywhere drop every browser's push
 * subscription on the server. The browser the person does it from stores its
 * own again; without that it goes silent with nothing saying so.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { noteWebPushAccount } from "@/lib/notifications/web-push-subscription";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";

import { PasswordCard } from "../password-card";
import { SecuritySessionsCard } from "../security-sessions-card";

const PUSH = "/api/notifications/web-push";

async function subscribedBrowser(): Promise<void> {
  vi.spyOn(navigator.serviceWorker, "getRegistration").mockResolvedValue({
    pushManager: {
      getSubscription: async () => ({
        toJSON: () => ({
          endpoint: "https://push.example.test/send/abc",
          keys: { p256dh: "p256dh-key", auth: "auth-key" },
        }),
      }),
    },
  } as unknown as ServiceWorkerRegistration);
  await noteWebPushAccount("user-1");
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("browser push after the sign-ins ended", () => {
  it("is stored again after a password change", async () => {
    await subscribedBrowser();
    const api = stubFetch()
      .on("POST", "/api/auth/password", { data: { updated: true } })
      .on("POST", PUSH, { data: { subscribed: true } });
    const { screen } = await renderWithApp(<PasswordCard />);

    await screen.getByRole("button", { name: "Change password" }).click();
    for (const id of ["current", "new", "confirm"]) {
      const field = document.getElementById(`${id}-password`);
      await screen.getByLabelText(labelOf(field), { exact: true }).fill("pw");
    }
    await screen
      .getByRole("dialog")
      .getByRole("button", { name: "Change password" })
      .click();

    await expect.poll(() => api.calls("POST", PUSH).length).toBe(1);
  });

  it("is stored again after signing out everywhere", async () => {
    await subscribedBrowser();
    const api = stubFetch()
      .on("GET", "/api/auth/me/sessions", { data: { sessions: [] } })
      .on("DELETE", "/api/auth/me/sessions", { data: { sessionsRevoked: 1 } })
      .on("POST", PUSH, { data: { subscribed: true } });
    const { screen } = await renderWithApp(
      <SecuritySessionsCard isAuthenticated />,
    );

    await screen.getByRole("button", { name: "Active sessions" }).click();
    await screen
      .getByRole("button", { name: "Sign out everywhere else" })
      .click();
    await screen
      .getByRole("alertdialog")
      .getByRole("button", { name: "Sign out everywhere else" })
      .click();

    await expect.poll(() => api.calls("POST", PUSH).length).toBe(1);
  });
});

function labelOf(field: HTMLElement | null): string {
  return document.querySelector(`label[for="${field?.id}"]`)?.textContent ?? "";
}
