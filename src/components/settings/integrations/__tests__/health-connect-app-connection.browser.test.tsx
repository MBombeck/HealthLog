/**
 * The pairing sheet of the Android app, driven in a real browser.
 *
 * Someone whose only screen is the phone cannot scan it, so everything the
 * mint answers has a counterpart to read or tap: the code and the server
 * address as text with a copy button, and on an Android browser the link that
 * opens the app. The address is the one inside the link, never this page's
 * own origin, so typing and scanning reach the same server.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { Toaster } from "@/components/ui/sonner";

import { stubFetch } from "../../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../../tests/browser/render";
import { HealthConnectAppConnection } from "../health-connect-app-connection";

const CODE = "hcp_0123456789abcdef0123456789abcdef";
const SERVER = "https://health.example.org";
// The app's own scheme is the server's to choose; the sheet passes it on.
const LINK = `example-app://pair?${new URLSearchParams({ server: SERVER, code: CODE })}`;

const PIXEL =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1";

async function openSheet(userAgent: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  const api = stubFetch()
    .on("GET", "/api/auth/me/devices", { data: { devices: [] } })
    .on("POST", "/api/health-connect/pairing", {
      data: {
        code: CODE,
        link: LINK,
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
      },
    });
  const { screen } = await renderWithApp(
    <>
      <HealthConnectAppConnection />
      <Toaster />
    </>,
  );
  await screen.getByRole("button", { name: "Connect Android device" }).click();
  await expect
    .element(screen.getByTestId("health-connect-app-qr"))
    .toBeVisible();
  return { screen, api };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("<HealthConnectAppConnection> pairing sheet", () => {
  it("shows the code in groups and the link's server address, each with copy", async () => {
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    const { screen } = await openSheet(IPHONE);

    const code = screen.getByTestId("health-connect-app-code");
    await expect.element(code).toBeVisible();
    const groups = [...code.element().children].map((g) => g.textContent);
    expect(groups).toEqual(CODE.match(/.{4}/g));
    // The gaps are layout: selected by hand, the code comes out unbroken.
    expect((code.element() as HTMLElement).innerText).toBe(CODE);
    await expect
      .element(screen.getByTestId("health-connect-app-server"))
      .toHaveTextContent(SERVER);

    await screen.getByRole("button", { name: "Copy one-time code" }).click();
    expect(writeText).toHaveBeenLastCalledWith(CODE);
    await screen.getByRole("button", { name: "Copy server address" }).click();
    expect(writeText).toHaveBeenLastCalledWith(SERVER);
  });

  it("offers the link that opens the app on an Android browser", async () => {
    const { screen } = await openSheet(PIXEL);
    const open = screen.getByRole("link", { name: "Open in HealthLog Sync" });
    await expect.element(open).toBeVisible();
    await expect.element(open).toHaveAttribute("href", LINK);
    // Without the app installed the tap does nothing, so the text stays.
    await expect
      .element(screen.getByTestId("health-connect-app-code"))
      .toBeVisible();
    await expect
      .element(screen.getByTestId("health-connect-app-new-code"))
      .toBeVisible();
  });

  it("leaves the link out where no app could answer it", async () => {
    const { screen } = await openSheet(IPHONE);
    await expect
      .element(screen.getByTestId("health-connect-app-code"))
      .toBeVisible();
    expect(document.querySelector("a[href^='example-app:']")).toBeNull();
  });

  it("says so when the browser refuses to copy", async () => {
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new Error("denied"),
    );
    const { screen } = await openSheet(IPHONE);
    await screen.getByRole("button", { name: "Copy one-time code" }).click();
    await expect
      .element(
        screen.getByText(
          "Could not copy. Select the text and copy it by hand.",
        ),
      )
      .toBeVisible();
    expect(
      document.querySelector("[data-sonner-toast][data-type='error']"),
    ).not.toBeNull();
  });

  it("says why no new code came, and keeps the one that still works", async () => {
    const { screen, api } = await openSheet(PIXEL);
    api.on("POST", "/api/health-connect/pairing", {
      status: 429,
      error: "Too many pairing codes, try again later",
    });
    await screen.getByTestId("health-connect-app-new-code").click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await expect
      .element(screen.getByTestId("health-connect-app-code"))
      .toBeVisible();
  });
});
