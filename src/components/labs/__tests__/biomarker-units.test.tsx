import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";

/**
 * The units sheet edits the set the server holds, not the one it opened
 * with: it shows the marker's detail read, and a change is applied to the
 * set read afresh right before the save. A unit another tab or a scan review
 * stored in the meantime therefore stays.
 */

vi.mock("@/lib/api/api-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/api-fetch")>()),
  apiGet: vi.fn(),
  apiPut: vi.fn(),
}));

import { apiGet, apiPut } from "@/lib/api/api-fetch";
import { BiomarkerUnits, saveMarkerUnitEdit } from "../biomarker-units";
import type { BiomarkerDto } from "../types";

const MARKER: BiomarkerDto = {
  id: "bm-1",
  name: "Erythrocytes",
  unit: "10^3/µL",
  lowerBound: null,
  upperBound: null,
  panel: null,
  analyteKey: null,
  hasContext: false,
  context: null,
  hidden: false,
  units: [{ unit: "mil/mm3", factor: 1000 }],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const STORED_ELSEWHERE = [
  { unit: "mil/mm3", factor: 1000 },
  { unit: "/nL", factor: 1000 },
];

function client() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPut).mockReset();
});

describe("<BiomarkerUnits>", () => {
  it("shows the set of the marker's detail read, not the one it opened with", () => {
    const queryClient = client();
    queryClient.setQueryData(queryKeys.biomarkerDetail(MARKER.id), {
      ...MARKER,
      units: STORED_ELSEWHERE,
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initialLocale="en">
          <BiomarkerUnits marker={MARKER} canEdit />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(html).toContain('aria-label="Remove mil/mm3"');
    expect(html).toContain('aria-label="Remove /nL"');
  });
});

describe("saveMarkerUnitEdit", () => {
  it("adds onto the set the server holds now", async () => {
    const queryClient = client();
    queryClient.setQueryData(queryKeys.biomarkerDetail(MARKER.id), MARKER);
    vi.mocked(apiGet).mockResolvedValue({ ...MARKER, units: STORED_ELSEWHERE });
    vi.mocked(apiPut).mockResolvedValue(MARKER);

    await saveMarkerUnitEdit(
      queryClient,
      MARKER.id,
      { add: { unit: "T/L", factor: 1000 } },
      "shown",
    );

    expect(apiGet).toHaveBeenCalledWith(`/api/biomarkers/${MARKER.id}`);
    expect(apiPut).toHaveBeenCalledWith(`/api/biomarkers/${MARKER.id}`, {
      units: [...STORED_ELSEWHERE, { unit: "T/L", factor: 1000 }],
      // What the factor was typed against, not what the marker has by now.
      numbersUnit: "shown",
    });
  });

  it("removes from the set the server holds now, keeping what it added", async () => {
    const queryClient = client();
    queryClient.setQueryData(queryKeys.biomarkerDetail(MARKER.id), MARKER);
    vi.mocked(apiGet).mockResolvedValue({ ...MARKER, units: STORED_ELSEWHERE });
    vi.mocked(apiPut).mockResolvedValue(MARKER);

    await saveMarkerUnitEdit(
      queryClient,
      MARKER.id,
      { remove: "mil/mm3" },
      "shown",
    );

    expect(apiPut).toHaveBeenCalledWith(`/api/biomarkers/${MARKER.id}`, {
      units: [{ unit: "/nL", factor: 1000 }],
      numbersUnit: MARKER.unit,
    });
  });
});
