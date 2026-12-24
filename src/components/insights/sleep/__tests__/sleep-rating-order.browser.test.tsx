/** Two faces tapped quickly: the second request waits for the first. */
import { expect, it } from "vitest";

import { stubFetch } from "../../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../../tests/browser/render";
import { useSaveSleepRating } from "../sleep-rating";

function Faces() {
  const save = useSaveSleepRating();
  return [3, 5].map((rating) => (
    <button
      key={rating}
      onClick={() => save.mutate({ date: "2026-09-15", rating })}
    >
      {rating}
    </button>
  ));
}

it("sends one rating after the other", async () => {
  const api = stubFetch();
  const first = api.deferred("PUT", "/api/sleep/rating");
  const { screen } = await renderWithApp(<Faces />);
  await screen.getByRole("button", { name: "3" }).click();
  await screen.getByRole("button", { name: "5" }).click();
  expect(api.calls("PUT", "/api/sleep/rating")).toHaveLength(1);
  first.release({ data: {} });
  await expect
    .poll(() => api.calls("PUT", "/api/sleep/rating").map((r) => r.body))
    .toEqual([
      { date: "2026-09-15", rating: 3 },
      { date: "2026-09-15", rating: 5 },
    ]);
});
