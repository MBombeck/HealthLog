/**
 * The remembered last day of the day layer: bound to its account and record,
 * gone at a session end, and never a reason to throw when storage refuses.
 */
import { describe, expect, it } from "vitest";

import {
  clearLastDay,
  LAST_DAY_STORAGE_KEY,
  readDayOpen,
  readLastDay,
  writeDayClosed,
  writeLastDay,
} from "../last-day";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

const TODAY = "2026-10-06";

const throwing = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
  removeItem: () => {
    throw new Error("SecurityError");
  },
};

describe("last day", () => {
  it("gives the day back to the account and record that opened it", () => {
    const storage = memoryStorage();
    writeLastDay("u1:own", "2026-10-05", TODAY, storage);
    expect(readLastDay("u1:own", TODAY, storage)).toBe("2026-10-05");
  });

  it("gives nothing to another account, another record or no session", () => {
    const storage = memoryStorage();
    writeLastDay("u1:own", "2026-10-05", TODAY, storage);
    expect(readLastDay("u2:own", TODAY, storage)).toBeNull();
    expect(readLastDay("u1:rec-9", TODAY, storage)).toBeNull();
    expect(readLastDay(null, TODAY, storage)).toBeNull();
  });

  it("is gone after a session end", () => {
    const storage = memoryStorage();
    writeLastDay("u1:own", "2026-10-05", TODAY, storage);
    clearLastDay(storage);
    expect(storage.map.has(LAST_DAY_STORAGE_KEY)).toBe(false);
    expect(readLastDay("u1:own", TODAY, storage)).toBeNull();
  });

  it("reads a damaged value as nothing", () => {
    const storage = memoryStorage();
    storage.setItem(LAST_DAY_STORAGE_KEY, "{not json");
    expect(readLastDay("u1:own", TODAY, storage)).toBeNull();
    storage.setItem(
      LAST_DAY_STORAGE_KEY,
      JSON.stringify({ owner: "u1:own", day: "yesterday" }),
    );
    expect(readLastDay("u1:own", TODAY, storage)).toBeNull();
  });

  it("never throws when storage refuses", () => {
    expect(readLastDay("u1:own", TODAY, throwing)).toBeNull();
    expect(() =>
      writeLastDay("u1:own", "2026-10-05", TODAY, throwing),
    ).not.toThrow();
    expect(() => clearLastDay(throwing)).not.toThrow();
  });
});

describe("a day left open", () => {
  it("is open once opened, and stays open until the person folds it", () => {
    const storage = memoryStorage();
    expect(readDayOpen("u1:own", TODAY, storage)).toBe(false);
    writeLastDay("u1:own", "2026-10-05", TODAY, storage);
    expect(readDayOpen("u1:own", TODAY, storage)).toBe(true);
    writeDayClosed("u1:own", storage);
    expect(readDayOpen("u1:own", TODAY, storage)).toBe(false);
    // The day itself is kept for the edge.
    expect(readLastDay("u1:own", TODAY, storage)).toBe("2026-10-05");
    // Opening it again opens it again.
    writeLastDay("u1:own", "2026-10-05", TODAY, storage);
    expect(readDayOpen("u1:own", TODAY, storage)).toBe(true);
  });

  it("is never open for another account, an older value or a refusing store", () => {
    const storage = memoryStorage();
    writeLastDay("u1:own", "2026-10-05", TODAY, storage);
    expect(readDayOpen("u2:own", TODAY, storage)).toBe(false);
    storage.map.set(
      LAST_DAY_STORAGE_KEY,
      JSON.stringify({ owner: "u1:own", day: "2026-10-05", open: true }),
    );
    expect(readDayOpen("u1:own", TODAY, storage)).toBe(false);
    expect(readDayOpen("u1:own", TODAY, throwing)).toBe(false);
    expect(() => writeDayClosed("u1:own", throwing)).not.toThrow();
  });
});

describe("a remembered day from an earlier day", () => {
  // The edge names the remembered day even while it is shut: a day looked at
  // weeks ago must not keep labelling it.
  it("is forgotten once the calendar day has turned", () => {
    const storage = memoryStorage();
    writeLastDay("u1:own", "2026-10-05", TODAY, storage);
    expect(readLastDay("u1:own", TODAY, storage)).toBe("2026-10-05");
    expect(readLastDay("u1:own", "2026-10-07", storage)).toBeNull();
    expect(readDayOpen("u1:own", "2026-10-07", storage)).toBe(false);
  });

  it("stays for the day it was written on after the person folds it", () => {
    const storage = memoryStorage();
    writeLastDay("u1:own", "2026-10-05", TODAY, storage);
    writeDayClosed("u1:own", storage);
    expect(readLastDay("u1:own", TODAY, storage)).toBe("2026-10-05");
    expect(readLastDay("u1:own", "2026-10-07", storage)).toBeNull();
  });

  it("counts a value without its writing day as stale", () => {
    const storage = memoryStorage();
    storage.map.set(
      LAST_DAY_STORAGE_KEY,
      JSON.stringify({ owner: "u1:own", day: "2026-10-05", open: true }),
    );
    expect(readLastDay("u1:own", TODAY, storage)).toBeNull();
    expect(readDayOpen("u1:own", TODAY, storage)).toBe(false);
  });

  it("is written again for today when the same day is opened on a later day", () => {
    const storage = memoryStorage();
    writeLastDay("u1:own", "2026-10-05", TODAY, storage);
    writeLastDay("u1:own", "2026-10-05", "2026-10-07", storage);
    expect(readLastDay("u1:own", "2026-10-07", storage)).toBe("2026-10-05");
  });
});
