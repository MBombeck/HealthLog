/**
 * The document title names the page, and changes when the page does.
 *
 * Next's route announcer reads `document.title` after every client
 * navigation and speaks it only when it changed; one title for every page
 * meant silence. The shell names the page after its navigation destination,
 * a surface below it may name it more precisely, and a `<title>` Next mounts
 * for the next page does not take the name back.
 */
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import {
  useDocumentTitle,
  useShellDocumentTitle,
} from "@/lib/navigation/route-title";

function Shell({ name, claim }: { name: string | null; claim?: string }) {
  useShellDocumentTitle(name);
  return claim === undefined ? null : <Claim name={claim} />;
}

function Claim({ name }: { name: string }) {
  useDocumentTitle(name);
  return null;
}

/** What Next does on every page it navigates to. */
function mountNextTitle(text: string) {
  const el = document.createElement("title");
  el.textContent = text;
  document.head.insertBefore(el, document.head.querySelector("title"));
  return el;
}

afterEach(() => {
  for (const el of document.head.querySelectorAll("title")) el.remove();
  document.title = "";
});

describe("document title", () => {
  it("names the page after its navigation destination", async () => {
    mountNextTitle("HealthLog");
    const screen = await render(<Shell name="Labs" />);
    expect(document.title).toBe("Labs | HealthLog");
    await screen.rerender(<Shell name="Mood" />);
    expect(document.title).toBe("Mood | HealthLog");
    await screen.unmount();
  });

  it("lets a surface below the shell name the page more precisely", async () => {
    mountNextTitle("HealthLog");
    const screen = await render(<Shell name="Insights" claim="Weight" />);
    expect(document.title).toBe("Weight | HealthLog");
    await screen.rerender(<Shell name="Insights" claim="Sleep" />);
    expect(document.title).toBe("Sleep | HealthLog");
    await screen.rerender(<Shell name="Insights" />);
    expect(document.title).toBe("Insights | HealthLog");
    await screen.unmount();
  });

  it("leaves the route's own metadata title alone when nothing names the page", async () => {
    mountNextTitle("Sign in | HealthLog");
    const screen = await render(<Shell name={null} />);
    expect(document.title).toBe("Sign in | HealthLog");
    await screen.unmount();
  });

  it("gives the metadata title back when the page stops naming itself", async () => {
    mountNextTitle("HealthLog");
    const screen = await render(<Shell name="Labs" />);
    expect(document.title).toBe("Labs | HealthLog");
    await screen.rerender(<Shell name={null} />);
    expect(document.title).toBe("HealthLog");
    await screen.unmount();
  });

  it("puts the name back when Next mounts a fresh metadata title", async () => {
    mountNextTitle("HealthLog");
    const screen = await render(<Shell name="Labs" />);
    mountNextTitle("HealthLog");
    await expect.poll(() => document.title).toBe("Labs | HealthLog");
    await screen.unmount();
  });
});
