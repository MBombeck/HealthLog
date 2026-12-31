/**
 * Where the keyboard is after a finding is dismissed: on the button that
 * takes its place, and back again. The pressed button is gone by then, and a
 * focus nobody moves falls to the top of the page.
 */
import { expect, it } from "vitest";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { DiscoveredRelations } from "../discovered-relations";

const pair = (outcome: string, finding: string) => ({
  behaviour: "CAFFEINE",
  outcome,
  n: 40,
  r: 0.5,
  pValue: 0.001,
  qValue: 0.02,
  lagDays: 1,
  finding,
  patternId: outcome,
});

it("moves the focus with the decision, both ways", async () => {
  stubFetch().on("PATCH", "/api/insights/patterns/WEIGHT", (request) => ({
    data: { id: "WEIGHT", ...(request.body as { dismissed: boolean }) },
  }));
  const { screen } = await renderWithApp(
    <DiscoveredRelations
      pairs={[pair("MOOD", "First."), pair("WEIGHT", "Second.")]}
    />,
  );
  await screen.getByRole("button", { name: "Dismiss: Second." }).click();
  const restore = screen.getByRole("button", { name: "Show again: Second." });
  await expect.element(restore).toHaveFocus();
  await restore.click();
  await expect
    .element(screen.getByRole("button", { name: "Dismiss: Second." }))
    .toHaveFocus();
});
