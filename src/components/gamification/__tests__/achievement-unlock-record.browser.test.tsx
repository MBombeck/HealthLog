/**
 * An achievement has the same id on every account, so what has been seen is
 * kept per person AND record: opening a shared record neither announces that
 * record's old unlocks nor marks them seen on the reader's own.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { setRecordScope } from "@/lib/query-keys/record-scope";
import { renderWithApp } from "../../../../tests/browser/render";

const unlocked = (id: string) => ({
  id,
  unlocked: true,
  isHidden: false,
  titleKey: "achievements.title",
  descriptionKey: "achievements.title",
});
const state = vi.hoisted(() => ({ data: { achievements: [] as unknown[] } }));
vi.mock("@/lib/queries/use-achievements-query", () => ({
  useAchievementsQuery: () => state,
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ isAuthenticated: true, user: { id: "person" } }),
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast/priority", () => ({
  showInformationalToast: toast,
}));

import { AchievementUnlockNotifier } from "../achievement-unlock-notifier";

const seen = (key: string) =>
  JSON.parse(localStorage.getItem(`healthlog-achievements-seen:${key}`) ?? "0");

beforeEach(() => {
  localStorage.setItem(
    "healthlog-achievements-seen:person",
    JSON.stringify(["own-1"]),
  );
});
afterEach(() => {
  setRecordScope(null);
  localStorage.clear();
});

it("keeps a shared record's unlocks apart from the reader's own", async () => {
  state.data = { achievements: [unlocked("own-1"), unlocked("theirs-1")] };
  setRecordScope("owner");
  await renderWithApp(<AchievementUnlockNotifier userId="person" />);

  await vi.waitFor(() =>
    expect(seen("person:owner")).toEqual(["own-1", "theirs-1"]),
  );
  expect(toast).not.toHaveBeenCalled();
  expect(seen("person")).toEqual(["own-1"]);
});
