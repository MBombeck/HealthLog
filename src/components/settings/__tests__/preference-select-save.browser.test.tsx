/**
 * A preference chosen in the settings stays on screen while the account that
 * carries it is fetched again. The select used to drop back to the old value
 * for that moment, and then jump.
 */
import { expect, it } from "vitest";

import { queryKeys } from "@/lib/query-keys";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import {
  authUser,
  renderWithApp,
  testQueryClient,
} from "../../../../tests/browser/render";
import { UnitPreferenceSelect } from "../unit-preference-select";

it("keeps the new unit system and marks what the server words with it", async () => {
  const api = stubFetch().on("PATCH", "/api/auth/me/unit-preference", {
    data: { unitPreference: "imperial" },
  });
  const me = api.deferred("GET", "/api/auth/me");
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.dailyDigest(), {});
  const { screen } = await renderWithApp(
    <UnitPreferenceSelect isAuthenticated />,
    { queryClient },
  );
  const select = screen.getByTestId("settings-unit-preference-select");
  await select.selectOptions("imperial");
  await expect.poll(() => api.calls("GET", "/api/auth/me").length).toBe(1);
  await expect.element(select).toHaveValue("imperial");
  expect(
    queryClient.getQueryState(queryKeys.dailyDigest())?.isInvalidated,
  ).toBe(true);
  me.release({ data: authUser({ unitPreference: "imperial" }) });
  await expect.element(select).toBeEnabled();
  await expect.element(select).toHaveValue("imperial");
});
