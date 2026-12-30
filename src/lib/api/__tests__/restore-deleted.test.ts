import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ apiPost: vi.fn() }));
vi.mock("@/lib/api/api-fetch", () => ({ apiPost: h.apiPost }));

import { restoreDeleted } from "../restore-deleted";

describe("restoreDeleted", () => {
  beforeEach(() => h.apiPost.mockReset());

  it("fails when the route brought nothing back", async () => {
    h.apiPost.mockResolvedValue({ restored: 0 });
    await expect(restoreDeleted("/api/labs/restore", ["a"])).rejects.toThrow();
  });

  it("answers when rows came back, blood pressure siblings included", async () => {
    h.apiPost.mockResolvedValue({ restored: 3 });
    await restoreDeleted("/api/measurements/restore", ["a"]);
    expect(h.apiPost).toHaveBeenCalledWith("/api/measurements/restore", {
      ids: ["a"],
    });
  });
});
