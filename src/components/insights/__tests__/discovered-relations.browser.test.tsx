/**
 * Where the keyboard is after a finding is dismissed: on the button that
 * takes its place, and back again. The pressed button is gone by then, and a
 * focus nobody moves falls to the top of the page.
 */
import { useQuery } from "@tanstack/react-query";
import { expect, it } from "vitest";

import { queryKeys } from "@/lib/query-keys";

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
  dismissed: false,
});

/** The list over its own query, so a decision is read back as in the app. */
function Relations({ read }: { read: () => ReturnType<typeof pair>[] }) {
  const { data = [] } = useQuery({
    queryKey: queryKeys.insightsCorrelations(),
    queryFn: async () => read(),
  });
  return <DiscoveredRelations pairs={data} />;
}

it("moves the focus with the decision, both ways", async () => {
  const second = pair("WEIGHT", "Second.");
  stubFetch().on("PATCH", "/api/insights/patterns/WEIGHT", (request) => {
    second.dismissed = (request.body as { dismissed: boolean }).dismissed;
    return { data: { id: "WEIGHT", dismissed: second.dismissed } };
  });
  const { screen } = await renderWithApp(
    <Relations read={() => [pair("MOOD", "First."), { ...second }]} />,
  );
  await screen.getByRole("button", { name: "Dismiss: Second." }).click();
  const restore = screen.getByRole("button", { name: "Show again: Second." });
  await expect.element(restore).toHaveFocus();
  await restore.click();
  await expect
    .element(screen.getByRole("button", { name: "Dismiss: Second." }))
    .toHaveFocus();
});
