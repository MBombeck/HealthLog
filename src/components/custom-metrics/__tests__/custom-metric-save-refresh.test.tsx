/**
 * Saving a custom metric makes the cached list stale. The measurements page
 * reads that list from the cache when the person comes back to it, so a new
 * metric stayed missing there until a full reload.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { queryKeys } from "@/lib/query-keys";

const { apiPost, apiPatch } = vi.hoisted(() => ({
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
}));
vi.mock("@/lib/api/api-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/api-fetch")>()),
  apiPost,
  apiPatch,
}));

import { useSaveCustomMetric } from "../custom-metric-form";
import type { CustomMetricDto } from "../types";

const metric = { id: "m1", name: "Grip strength" } as CustomMetricDto;

function mountSave(existing?: CustomMetricDto) {
  const client = new QueryClient();
  client.setQueryData(queryKeys.customMetrics(), { customMetrics: [] });
  let save!: ReturnType<typeof useSaveCustomMetric>;
  function Probe() {
    save = useSaveCustomMetric(existing);
    return null;
  }
  renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Probe />
    </QueryClientProvider>,
  );
  const listIsStale = () =>
    client.getQueryState(queryKeys.customMetrics())?.isInvalidated;
  return { save, listIsStale };
}

describe("useSaveCustomMetric", () => {
  beforeEach(() => vi.resetAllMocks());

  it("marks the cached list stale after a new metric is saved", async () => {
    apiPost.mockResolvedValue(metric);
    const { save, listIsStale } = mountSave();
    expect(listIsStale()).toBe(false);
    await expect(save({ name: metric.name })).resolves.toBe(metric);
    expect(listIsStale()).toBe(true);
  });

  it("marks the cached list stale after an edit", async () => {
    apiPatch.mockResolvedValue(metric);
    const { save, listIsStale } = mountSave(metric);
    await save({ name: "Grip" });
    expect(listIsStale()).toBe(true);
  });

  it("leaves the list alone when the save is refused", async () => {
    apiPost.mockRejectedValue(new Error("refused"));
    const { save, listIsStale } = mountSave();
    await expect(save({ name: metric.name })).rejects.toThrow("refused");
    expect(listIsStale()).toBe(false);
  });
});
