/**
 * An order waits for Save, so leaving with a moved row asks before it drops
 * the draft, and an untouched list lets the person go.
 */
import { describe, expect, it } from "vitest";

import { ModuleOrderEditor } from "@/components/module-list/module-order-editor";
import { installPopStateGuards } from "@/lib/navigation/popstate-guard";

import { renderWithApp } from "../../../../tests/browser/render";

const ITEMS = [
  { id: "a", name: "Alpha" },
  { id: "b", name: "Beta" },
];

async function mount() {
  const { screen } = await renderWithApp(
    <>
      <a href="/elsewhere">Elsewhere</a>
      <ModuleOrderEditor items={ITEMS} onSave={async () => true} />
    </>,
  );
  const link = screen.container.querySelector("a")!;
  let followed = 0;
  link.addEventListener("click", (event) => {
    if (!event.defaultPrevented) followed += 1;
    // The test page itself is never left.
    event.preventDefault();
  });
  return { screen, link, followed: () => followed };
}

// As `instrumentation-client.ts` does in the app.
installPopStateGuards();

const question = () => document.querySelector('[role="alertdialog"]');

describe("leaving an order that was not saved", () => {
  it("asks, and keeps the draft when the person stays", async () => {
    const { screen, link, followed } = await mount();
    screen.container
      .querySelector<HTMLButtonElement>('[data-slot="arrange-down"]')!
      .click();
    await expect
      .poll(() => document.querySelector('[data-slot="module-order-save"]'))
      .not.toBeNull();

    link.click();
    await expect.poll(question).not.toBeNull();
    expect(followed()).toBe(0);

    question()!.querySelector("button")!.click();
    await expect.poll(question).toBeNull();
    const rows = [
      ...screen.container.querySelectorAll('[data-slot="module-reorder-row"]'),
    ].map((row) => row.textContent);
    expect(rows).toEqual(["Beta", "Alpha"]);
  });

  it("lets go of an untouched list without a question", async () => {
    const { link, followed } = await mount();
    link.click();
    expect(followed()).toBe(1);
    expect(question()).toBeNull();
  });

  it("asks once on Back with two moved lists, and Discard leaves", async () => {
    window.history.pushState(null, "", "?page=before");
    window.history.pushState(null, "", "?page=lists");
    const { screen } = await renderWithApp(
      <>
        <ModuleOrderEditor items={ITEMS} onSave={async () => true} />
        <ModuleOrderEditor items={ITEMS} onSave={async () => true} />
      </>,
    );
    const editors = 2;
    for (let i = 0; i < editors; i += 1) {
      screen.container
        .querySelectorAll<HTMLButtonElement>('[data-slot="arrange-down"]')
        [i * ITEMS.length].click();
    }
    await expect
      .poll(
        () =>
          document.querySelectorAll('[data-slot="module-order-save"]').length,
      )
      .toBe(editors);

    // Staying keeps both drafts, and the next Back asks again.
    window.history.back();
    await expect.poll(question).not.toBeNull();
    expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(1);
    question()!.querySelector("button")!.click();
    await expect.poll(question).toBeNull();
    await expect.poll(() => window.location.search).toBe("?page=lists");

    window.history.back();
    await expect.poll(question).not.toBeNull();
    [...question()!.querySelectorAll("button")].at(-1)!.click();
    await expect.poll(() => window.location.search).toBe("?page=before");
    // A second lock would answer the confirmed step within these tasks.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(question()).toBeNull();
    expect(window.location.search).toBe("?page=before");
  });
});
