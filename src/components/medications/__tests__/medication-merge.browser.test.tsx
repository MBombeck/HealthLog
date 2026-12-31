/**
 * "Same as one I already track" (#2247): what the person reads before
 * confirming, what is sent, and the way back.
 */
import { expect, it } from "vitest";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { MedicationMergeRows } from "@/components/medications/merge/medication-merge-rows";
import { DangerZoneBody } from "@/components/medications/sections/destructive-zone-section";
import type { MergeView } from "@/lib/medications/merge/view";

const PATH = "/api/medications/apple/merge";
const EMPTY: MergeView = {
  candidates: [],
  suggestedId: null,
  merged: [],
  mergedCount: 0,
  preview: null,
};
const CANDIDATES: MergeView = {
  ...EMPTY,
  candidates: [
    { id: "own", name: "Ramipril", dose: "5 mg" },
    { id: "other", name: "Ibuprofen", dose: "400 mg" },
  ],
  suggestedId: "own",
};

it("says what stays, moves and is kept once, and sends those counts", async () => {
  const api = stubFetch()
    .on("GET", PATH, {
      data: {
        ...CANDIDATES,
        preview: { moved: 12, joined: 1, setsAside: true, separableDays: 30 },
      },
    })
    .on("POST", PATH, { data: { medicationId: "own" } });
  const { screen } = await renderWithApp(
    <MedicationMergeRows
      medication={{ id: "apple", name: "Ramipril Apple" }}
    />,
  );
  await screen
    .getByRole("button", { name: "Same as one I already track" })
    .click();
  await expect
    .element(screen.getByText(/^Ramipril stays, with its plan/))
    .toBeVisible();
  await expect.element(screen.getByText("12 intakes move over")).toBeVisible();
  await expect
    .element(screen.getByText("1 intake is on both and is kept once"))
    .toBeVisible();
  await expect
    .element(
      screen.getByText(
        "The plan, supply and note of Ramipril Apple no longer apply",
      ),
    )
    .toBeVisible();
  await expect
    .element(screen.getByText("You can separate them again for 30 days"))
    .toBeVisible();
  await screen.getByRole("button", { name: "Merge" }).click();
  await expect
    .poll(() => api.calls("POST", PATH).map((call) => call.body))
    .toEqual([{ into: "own", expected: { moved: 12, joined: 1 } }]);
});

it("separates after a confirmation that names what goes back and what stays", async () => {
  const api = stubFetch()
    .on("GET", "/api/medications/own/merge", {
      data: {
        ...EMPTY,
        merged: [
          {
            medicationId: "apple",
            name: "Ramipril Apple",
            separableUntil: "2027-01-30T12:00:00.000Z",
            returning: 12,
            staying: 2,
          },
        ],
      },
    })
    .on("DELETE", PATH, { data: { medicationId: "apple" } });
  const { screen } = await renderWithApp(
    <MedicationMergeRows medication={{ id: "own", name: "Ramipril" }} />,
  );
  await screen
    .getByRole("button", { name: /Separate from Apple Health/ })
    .click();
  await expect
    .element(screen.getByText(/gets its plan and supply back, with 12 intakes/))
    .toBeVisible();
  await expect
    .element(
      screen.getByText(/2 newer intakes from Apple Health will stay with/),
    )
    .toBeVisible();
  expect(api.calls("DELETE", PATH)).toHaveLength(0);
  await screen.getByRole("button", { name: "Separate", exact: true }).click();
  await expect.poll(() => api.calls("DELETE", PATH).length).toBe(1);
});

it("shows nothing on a medication without either", async () => {
  const api = stubFetch().on("GET", PATH, { data: EMPTY });
  const { screen } = await renderWithApp(
    <MedicationMergeRows medication={{ id: "apple", name: "Ramipril" }} />,
  );
  await expect.poll(() => api.calls("GET", PATH).length).toBe(1);
  expect(screen.getByRole("button").elements()).toHaveLength(0);
});

it.each([
  [0, /^The medication, its schedules, /],
  [1, /^The medication, the one merged into it from Apple Health, its /],
])("says before deleting what goes with it (%i merged)", async (n, body) => {
  const api = stubFetch().on("GET", PATH, {
    data: { ...EMPTY, mergedCount: n },
  });
  const { screen } = await renderWithApp(
    <DangerZoneBody
      medicationId="apple"
      medicationName="Ramipril"
      intakeCount={0}
      compact
    />,
  );
  await expect.poll(() => api.calls("GET", PATH).length).toBe(1);
  await screen.getByRole("button", { name: "Delete" }).last().click();
  await expect.element(screen.getByText(body)).toBeVisible();
});
