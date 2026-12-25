import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearOfflineCachesForSessionEnd,
  deleteOldDashboardCopy,
} from "@/lib/pwa/session-caches";
import {
  readSource,
  readSourceFolder,
  stripComments,
} from "../../../__tests__/helpers/source-files";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the dashboard copy older releases kept in IndexedDB", () => {
  it("is deleted, and a browser without storage does not throw", () => {
    const deleteDatabase = vi.fn();
    vi.stubGlobal("indexedDB", { deleteDatabase });
    deleteOldDashboardCopy();
    expect(deleteDatabase).toHaveBeenCalledWith("healthlog-query-cache");

    vi.stubGlobal("indexedDB", undefined);
    expect(() => deleteOldDashboardCopy()).not.toThrow();
    vi.stubGlobal("indexedDB", {
      deleteDatabase: () => {
        throw new DOMException("denied", "SecurityError");
      },
    });
    expect(() => deleteOldDashboardCopy()).not.toThrow();
  });

  it("is written by nothing: no source file opens a browser database", () => {
    const opens = readSourceFolder("src", { floor: 1000 }).filter(
      ([, text]) =>
        text.includes("indexedDB") &&
        /\bindexedDB\??\.open\b/.test(stripComments(text)),
    );
    expect(opens.map(([file]) => file)).toEqual([]);
  });

  it("goes at every start of the app", () => {
    expect(
      readSource("src/components/providers.tsx", "export function Providers"),
    ).toMatch(/useEffect\(deleteOldDashboardCopy, \[\]\)/);
  });
});

describe("session-end CacheStorage cleanup", () => {
  it("deletes current and legacy HealthLog page and data caches only", async () => {
    const cacheNames = [
      "healthlog-static-v1.34.0",
      "healthlog-static-v1.15.20",
      "healthlog-pages-v1.34.0",
      "healthlog-pages-v1.15.20",
      "healthlog-data-v1.34.0",
      "healthlog-data-v1.15.20",
      "unrelated-app-static-v7",
      "workbox-precache-healthlog",
    ];
    const deleted: string[] = [];
    vi.stubGlobal("caches", {
      keys: async () => cacheNames,
      delete: async (name: string) => {
        deleted.push(name);
        return true;
      },
    });

    await clearOfflineCachesForSessionEnd();

    expect(deleted.sort()).toEqual([
      "healthlog-data-v1.15.20",
      "healthlog-data-v1.34.0",
      "healthlog-pages-v1.15.20",
      "healthlog-pages-v1.34.0",
    ]);
  });

  it("resolves where the browser has no CacheStorage", async () => {
    vi.stubGlobal("caches", undefined);
    await expect(clearOfflineCachesForSessionEnd()).resolves.toBeUndefined();
  });
});
