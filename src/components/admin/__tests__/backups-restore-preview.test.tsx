/**
 * The restore dialog's contents box asks once and says honestly why it has
 * nothing to show.
 *
 * A copy from an earlier version is read whole on the server, which took two
 * minutes for a large record; the dialog stopped waiting, retried, and the
 * server read the whole copy a second time (#1031). Pinned here: the preview
 * query is never retried and carries its own timeout, and a timeout reads as
 * "still being read", not as "could not be read".
 *
 * Mutation check: drop `retry: false` and the first case goes red; classify a
 * timeout as unavailable and the second goes red.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { ApiError } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";

const mocks = vi.hoisted(() => ({
  queries: [] as Array<Record<string, unknown>>,
  apiGet: vi.fn(async () => ({ summary: {}, newerTracks: 0 })),
  /** The preview query's own answer, where a case needs one. */
  preview: null as Record<string, unknown> | null,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/backups",
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("@/lib/api/api-fetch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/api-fetch")>();
  return { ...actual, apiGet: mocks.apiGet };
});

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: Record<string, unknown>) => {
    mocks.queries.push(options);
    if (mocks.preview) return mocks.preview;
    return {
      data: {
        rows: [
          {
            id: "b1",
            userId: "u1",
            username: "self-hoster",
            type: "WEEKLY_AUTO",
            sizeBytes: 1024,
            createdAt: "2026-09-01T03:00:00.000Z",
          },
        ],
        preWipeCopyDays: 14,
        schedule: {
          lastSuccessAt: "2026-09-01T03:00:00.000Z",
          lastSuccessAgeDays: 2,
          staleAfterDays: 9,
          stale: false,
          lastRun: null,
          lastRunFailed: false,
          lastRunIncomplete: false,
        },
      },
      isLoading: false,
      isError: false,
    };
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
    variables: undefined,
  }),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "u1", username: "testuser", role: "ADMIN" },
    isAuthenticated: true,
    isLoading: false,
    refetch: vi.fn(),
  }),
}));

import { I18nProvider } from "@/lib/i18n/context";
import {
  RestorePreview,
  restorePreviewFailure,
} from "../backups/restore-dialog";

describe("restore preview query", () => {
  it("is never retried and waits a bounded time", async () => {
    renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <RestorePreview backupId="b1" open />
      </I18nProvider>,
    );
    const key = JSON.stringify(queryKeys.adminBackupSummary("b1"));
    const preview = mocks.queries.find(
      (options) => JSON.stringify(options.queryKey) === key,
    );
    expect(preview).toBeDefined();
    expect(preview!.retry).toBe(false);

    await (preview!.queryFn as () => Promise<unknown>)();
    const [path, init] = mocks.apiGet.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(path).toBe("/api/admin/backups/b1/summary");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
});

describe("the newer workouts an undo does not bring back whole", () => {
  const render = (preview: Record<string, unknown>) => {
    mocks.preview = preview;
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <RestorePreview backupId="b1" open />
      </I18nProvider>,
    );
    mocks.preview = null;
    return html;
  };
  const answered = (newerTracks: number) =>
    render({ isSuccess: true, data: { summary: {}, newerTracks } });

  it("says how many there are, and nothing when there are none", () => {
    expect(answered(3)).toContain("sample data of 3 newer workouts.");
    expect(answered(1)).toContain("sample data of 1 newer workout.");
    expect(answered(0)).not.toContain("GPS");
  });

  it("warns without a number while the answer is still on its way", () => {
    const loading = render({ isLoading: true, error: null });
    expect(loading).toContain("no copy holds their GPS routes");
  });

  it("still warns, without a number, when the copy could not be read", () => {
    const failed = (error: unknown) => render({ isError: true, error });
    expect(failed(new ApiError("boom", 500))).toContain(
      "no copy holds their GPS routes",
    );
    // The restore would refuse this one, so nothing is at risk.
    expect(
      failed(new ApiError("key", 422, { errorCode: "backup.key.missing" })),
    ).not.toContain("GPS");
  });
});

describe("restorePreviewFailure", () => {
  it("reads a timeout as a copy still being read", () => {
    const timeout = new DOMException("signal timed out", "TimeoutError");
    expect(restorePreviewFailure(timeout)).toBe("stillReading");
  });

  it("names a missing key", () => {
    expect(
      restorePreviewFailure(
        new ApiError("key", 422, {
          errorCode: "backup.key.missing",
          keyIds: ["v1"],
        }),
      ),
    ).toBe("keyMissing");
  });

  it("calls everything else unavailable", () => {
    expect(restorePreviewFailure(new ApiError("boom", 500))).toBe(
      "unavailable",
    );
    expect(restorePreviewFailure(new TypeError("offline"))).toBe("unavailable");
  });
});
