/**
 * The height on the profile card follows the unit select beside it and stays
 * what the person left there.
 *
 *  - An account that answers after the first render brings its imperial unit
 *    and its height at once; the height used to be converted out of an empty
 *    field and came up blank, and a save then cleared it.
 *  - 180 and 181 cm are the same inch: the edit is still an edit once the
 *    unit changes under it.
 *
 * Mutation check, run: moving the unit block back behind the seed turns the
 * first case red, converting an edited opening in `heightInUnit` the second.
 */
import { expect, it } from "vitest";

import { stubFetch } from "../../../../../tests/browser/fetch-stub";
import { authUser, renderWithApp } from "../../../../../tests/browser/render";
import { AccountSection } from "@/components/settings/account-section";
import { queryKeys } from "@/lib/query-keys";

const PROFILE = "/api/auth/profile";

async function openCard(unit: "metric" | "imperial" | null) {
  const api = stubFetch().on("PUT", PROFILE, { data: {} });
  const app = await renderWithApp(<AccountSection />, {
    user: unit && { heightCm: 180, unitPreference: unit },
  });
  const answer = (unitPreference: "metric" | "imperial") =>
    app.queryClient.setQueryData(
      queryKeys.authMe(),
      authUser({ heightCm: 180, unitPreference }),
    );
  const save = async () => {
    await app.screen.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => api.calls("PUT", PROFILE)).toHaveLength(1);
    return api.calls("PUT", PROFILE)[0].body;
  };
  return { ...app, answer, save };
}

it("shows the stored height when the account and its unit arrive together", async () => {
  const { screen, answer, save } = await openCard(null);
  answer("imperial");
  await expect.element(screen.getByLabelText("Height in feet")).toHaveValue(5);
  await expect
    .element(screen.getByLabelText("Height in inches"))
    .toHaveValue(11);
  expect(await save()).not.toHaveProperty("heightCm");
});

it("sends a typed height after the unit changed under it", async () => {
  const { screen, answer, save } = await openCard("metric");
  await screen.getByLabelText("Height (cm)").fill("181");
  answer("imperial");
  await expect
    .element(screen.getByLabelText("Height in inches"))
    .toHaveValue(11);
  expect(await save()).toMatchObject({ heightCm: 180.34 });
});
