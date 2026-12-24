import { describe, expect, it } from "vitest";

import {
  foldChangeLosesSamples,
  type DenseIntradayFoldPolicy,
} from "@/lib/measurements/dense-intraday-fold-choices";

const ON_180: DenseIntradayFoldPolicy = {
  enabled: true,
  days: 180,
  lockedByEnv: false,
  active: true,
};
const OFF_180: DenseIntradayFoldPolicy = {
  ...ON_180,
  enabled: false,
  active: false,
};

describe("foldChangeLosesSamples", () => {
  it("names the window when the change folds samples kept until now", () => {
    expect(foldChangeLosesSamples(ON_180, { days: 90 })).toBe(90);
    expect(foldChangeLosesSamples(OFF_180, { enabled: true })).toBe(180);
    expect(foldChangeLosesSamples(OFF_180, { enabled: true, days: 365 })).toBe(
      365,
    );
  });

  it("is null for a change that folds nothing new", () => {
    expect(foldChangeLosesSamples(ON_180, { days: 365 })).toBeNull();
    expect(foldChangeLosesSamples(ON_180, { days: 180 })).toBeNull();
    expect(foldChangeLosesSamples(ON_180, { enabled: false })).toBeNull();
    expect(foldChangeLosesSamples(OFF_180, { days: 90 })).toBeNull();
    expect(
      foldChangeLosesSamples(
        { ...OFF_180, enabled: true, lockedByEnv: true },
        { days: 90 },
      ),
    ).toBeNull();
  });
});
