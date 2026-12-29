import { describe, expect, it } from "vitest";

import {
  isCoachDomainWithheld,
  moduleForCoachDomain,
} from "@/lib/ai/coach/results/domain-module";
import { coachStepDomainSchema } from "@/lib/ai/coach/stream-events";
import { coachScopeSourceSchema } from "@/lib/ai/coach/types";
import type { ModuleKey } from "@/lib/modules/registry";

/**
 * Domains read as a whole that no module owns: each reads across several, and
 * every block inside carries its own gate. A measurement-backed domain takes
 * its owner from `MODULE_SCOPED_SOURCES` and is not listed here.
 */
const NO_MODULE = ["correlations", "day", "snapshot"];

describe("the module that owns a stored Coach table", () => {
  it("withholds labs once the labs module is off", () => {
    const modules = { labs: false } as Record<ModuleKey, boolean>;
    expect(isCoachDomainWithheld("labs", modules)).toBe(true);
    expect(isCoachDomainWithheld("bp", modules)).toBe(false);
  });

  it("gives every domain read as a whole an owner or a stated reason", () => {
    const measured = new Set<string>(coachScopeSourceSchema.options);
    expect(
      coachStepDomainSchema.options.filter(
        (domain) =>
          !measured.has(domain) && moduleForCoachDomain(domain) === null,
      ),
    ).toEqual(NO_MODULE);
  });
});
