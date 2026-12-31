import { expect, it } from "vitest";

import { MODULE_GROUPS } from "@/lib/modules/groups";

import { renderWithApp } from "../../../../tests/browser/render";
import { ModuleGroupRows } from "../module-group-rows";

const group = (id: string) =>
  document.querySelector<HTMLDetailsElement>(`[data-module-group="${id}"]`)!;
const page = () =>
  renderWithApp(
    <ModuleGroupRows
      groups={MODULE_GROUPS}
      isOn={() => true}
      renderRow={(key) => <p>{key}</p>}
    />,
  );
const cameBack = () =>
  new Promise((resolve) =>
    window.addEventListener("popstate", resolve, { once: true }),
  );

it("finds the open groups again on Back, and closed on a fresh visit", async () => {
  window.history.replaceState({ kept: 1 }, "");
  const first = await page();
  await expect.poll(() => group("record")).toBeTruthy();
  group("record").open = true;
  await expect
    .poll(() => window.history.state)
    .toEqual({ kept: 1, openModuleGroups: ["record"] });
  await first.screen.unmount();

  // To the page behind the wrench, and from there to Modules by the menu.
  window.history.pushState({}, "");
  const fresh = await page();
  await expect.poll(() => group("record")).toBeTruthy();
  expect(group("record").open).toBe(false);
  await fresh.screen.unmount();

  const back = cameBack();
  window.history.back();
  await back;
  await page();
  await expect.poll(() => group("record")?.open).toBe(true);
  expect(group("measurements").open).toBe(false);
});
