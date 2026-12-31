/**
 * v1.39 — the needs → modules mapping, and the merge that protects a
 * decision somebody already made.
 *
 * The mapping is the one piece of the flow with a consequence that outlives
 * the screens: a module switched off here disappears from the navigation until
 * somebody finds it again in Settings. So the properties below are stated as
 * properties over the whole registry rather than as a table of examples — a
 * module key added to `MODULE_KEYS` next year is covered by them on the day it
 * lands, and an area that stops naming anything fails here rather than
 * shipping as a chip with no effect.
 */
import { describe, expect, it } from "vitest";

import {
  deriveOnboardingModuleDefaults,
  isModuleKey,
  isOptInModule,
  mergeDerivedModulePreferences,
  MODULE_REGISTRY,
  ONBOARDING_ALWAYS_ON_MODULES,
  ONBOARDING_AREA_KEYS,
  ONBOARDING_AREA_MODULES,
  OWNED_MODULE_KEYS,
  SELF_FILLING_MODULES,
  type ModuleKey,
  type OnboardingModuleNeeds,
} from "../registry";

import { measurementTypesOwnedBy } from "../measurement-scope";
import { SURFACE_MODULE } from "../surface";

/** The navigation destinations a module owns. */
const navOf = (key: string) =>
  Object.entries(SURFACE_MODULE).filter(
    ([id, owner]) => owner === key && id.startsWith("nav:"),
  );

/** A record with nothing in it — the state a first setup describes. */
const NO_DATA: ReadonlySet<string> = new Set();

function needs(
  overrides: Partial<OnboardingModuleNeeds> = {},
): OnboardingModuleNeeds {
  return {
    recordTarget: "me",
    areas: [],
    medication: "no",
    visit: "no",
    ...overrides,
  };
}

describe("the area → module map", () => {
  it("gives every area at least one module", () => {
    expect(ONBOARDING_AREA_KEYS.length).toBe(9);
    for (const area of ONBOARDING_AREA_KEYS) {
      expect(
        ONBOARDING_AREA_MODULES[area]?.length ?? 0,
        `area \`${area}\` names no module, so ticking it changes nothing`,
      ).toBeGreaterThan(0);
    }
  });

  it("names only real module keys", () => {
    for (const area of ONBOARDING_AREA_KEYS) {
      for (const key of ONBOARDING_AREA_MODULES[area]) {
        expect(isModuleKey(key), `\`${key}\` is not a module key`).toBe(true);
      }
    }
  });

  it("never names the Coach, which the flow deliberately does not offer", () => {
    const named = ONBOARDING_AREA_KEYS.flatMap(
      (area) => ONBOARDING_AREA_MODULES[area],
    );
    expect(named).not.toContain("coach");
  });
});

describe("deriveOnboardingModuleDefaults", () => {
  it("answers for every directly-owned module but the self-filling ones and the vaccinations, and for none of the delegated ones", () => {
    const derived = deriveOnboardingModuleDefaults(needs());
    expect(Object.keys(derived.preferences).sort()).toEqual(
      OWNED_MODULE_KEYS.filter(
        (key) => !SELF_FILLING_MODULES.has(key) && key !== "vaccinations",
      ).sort(),
    );
    expect(derived.preferences).not.toHaveProperty("cycle");
    expect(derived.preferences).not.toHaveProperty("coach");
    for (const key of OWNED_MODULE_KEYS) {
      expect(MODULE_REGISTRY[key].delegatesTo).toBeUndefined();
    }
  });

  it("keeps the always-on modules on however the questions are answered", () => {
    const answers: OnboardingModuleNeeds[] = [
      needs(),
      needs({ areas: [...ONBOARDING_AREA_KEYS], medication: "yes" }),
      needs({ recordTarget: "someone-else", visit: "within-a-month" }),
      needs({ recordTarget: "both", medication: "sometimes", visit: "later" }),
    ];
    for (const answer of answers) {
      const { preferences } = deriveOnboardingModuleDefaults(answer);
      for (const key of ONBOARDING_ALWAYS_ON_MODULES) {
        expect(
          preferences[key as keyof typeof preferences],
          `always-on module \`${key}\` was derived off`,
        ).toBe(true);
      }
    }
  });

  it("switches on exactly what the chosen areas name", () => {
    const { preferences, cycleTracking } = deriveOnboardingModuleDefaults(
      needs({ areas: ["glucose", "sleep", "mood"] }),
    );
    expect(preferences.glucose).toBe(true);
    expect(preferences.sleep).toBe(true);
    expect(preferences.recovery).toBe(true);
    expect(preferences.mood).toBe(true);
    expect(preferences.mentalHealth).toBe(true);
    expect(preferences.labs).toBe(false);
    expect(preferences.illness).toBe(false);
    expect(preferences).not.toHaveProperty("workouts");
    expect(cycleTracking).toBe(false);
  });

  it("stores no off for a module a connection can fill", () => {
    const { preferences } = deriveOnboardingModuleDefaults(
      needs({ areas: ["blood-pressure"] }),
    );
    expect(SELF_FILLING_MODULES.size).toBe(5);
    for (const key of SELF_FILLING_MODULES) {
      expect(preferences, key).not.toHaveProperty(key);
      // On without being asked for: nothing of it may stand in the navigation.
      expect(navOf(key), key).toEqual([]);
    }
    // A module that owns sensor readings and no navigation entry belongs here.
    for (const key of OWNED_MODULE_KEYS) {
      if (measurementTypesOwnedBy(key).length === 0) continue;
      if (navOf(key).length > 0) continue;
      expect(SELF_FILLING_MODULES.has(key), key).toBe(true);
    }
  });

  it("switches nothing off when the areas question was skipped", () => {
    const { preferences } = deriveOnboardingModuleDefaults(
      needs({ areasSkipped: true }),
    );
    expect(
      Object.entries(preferences)
        .filter(([, on]) => !on)
        .map(([key]) => key)
        .sort(),
    ).toEqual(["doctorReport", "medications"]);
  });

  it("reports the cycle area separately, because the module blob does not own it", () => {
    expect(deriveOnboardingModuleDefaults(needs({ areas: ["cycle"] }))).toEqual(
      expect.objectContaining({ cycleTracking: true }),
    );
    expect(deriveOnboardingModuleDefaults(needs()).cycleTracking).toBe(false);
  });

  it("follows the medication answer", () => {
    for (const answer of ["yes", "sometimes"] as const) {
      expect(
        deriveOnboardingModuleDefaults(needs({ medication: answer }))
          .preferences.medications,
      ).toBe(true);
    }
    expect(
      deriveOnboardingModuleDefaults(needs({ medication: "no" })).preferences
        .medications,
    ).toBe(false);
  });

  it("switches the doctor report on for any visit that is actually coming", () => {
    for (const visit of ["within-a-month", "later"] as const) {
      expect(
        deriveOnboardingModuleDefaults(needs({ visit })).preferences
          .doctorReport,
      ).toBe(true);
    }
    expect(
      deriveOnboardingModuleDefaults(needs({ visit: "no" })).preferences
        .doctorReport,
    ).toBe(false);
  });

  it("keeps medications and the doctor report at their default when not asked", () => {
    const { preferences } = deriveOnboardingModuleDefaults(
      needs({ medication: null, visit: null }),
    );
    expect(preferences.medications).toBe(true);
    expect(preferences.doctorReport).toBe(true);
  });

  it("switches the immunization log on for a record somebody else runs", () => {
    for (const recordTarget of ["someone-else", "both"] as const) {
      expect(
        deriveOnboardingModuleDefaults(needs({ recordTarget })).preferences
          .vaccinations,
      ).toBe(true);
    }
  });

  it("stores no off for a module that is on by default and no question names", () => {
    const { preferences } = deriveOnboardingModuleDefaults(needs());
    const asked = new Set<ModuleKey>([
      ...Object.values(ONBOARDING_AREA_MODULES).flat(),
      "medications",
      "doctorReport",
    ]);
    const never = OWNED_MODULE_KEYS.filter(
      (key) => !asked.has(key) && !isOptInModule(key),
    );
    expect(never).toContain("vaccinations");
    for (const key of never) expect(preferences[key], key).not.toBe(false);
  });

  it("leaves the opt-in surfaces off unless something asks for them", () => {
    const { preferences } = deriveOnboardingModuleDefaults(
      needs({ areas: [...ONBOARDING_AREA_KEYS] }),
    );
    expect(preferences.mcp).toBe(false);
    expect(preferences.nutrients).toBe(false);
  });
});

describe("mergeDerivedModulePreferences", () => {
  it("never turns off a module the person switched on by hand", () => {
    const { preferences } = deriveOnboardingModuleDefaults(needs());
    expect(preferences.mcp).toBe(false);
    expect(preferences.labs).toBe(false);

    const merged = mergeDerivedModulePreferences(
      { mcp: true, labs: true },
      preferences,
      NO_DATA,
    );
    expect(merged.mcp).toBe(true);
    expect(merged.labs).toBe(true);
  });

  it("does turn off a module the record only had by default", () => {
    const { preferences } = deriveOnboardingModuleDefaults(needs());
    const merged = mergeDerivedModulePreferences({}, preferences, NO_DATA);
    expect(merged.labs).toBe(false);
    expect(merged.illness).toBe(false);
  });

  it("switches on what the answers named even where the record had it off", () => {
    const { preferences } = deriveOnboardingModuleDefaults(
      needs({ areas: ["labs"] }),
    );
    const merged = mergeDerivedModulePreferences(
      { labs: false },
      preferences,
      NO_DATA,
    );
    expect(merged.labs).toBe(true);
  });

  it("drops a stored key that is not a module", () => {
    const { preferences } = deriveOnboardingModuleDefaults(needs());
    const merged = mergeDerivedModulePreferences(
      { weight: false, nonsense: true },
      preferences,
      NO_DATA,
    );
    expect(merged).not.toHaveProperty("weight");
    expect(merged).not.toHaveProperty("nonsense");
  });

  it("never switches off a domain the record already holds rows in", () => {
    const { preferences } = deriveOnboardingModuleDefaults(needs());
    expect(preferences.labs).toBe(false);
    expect(preferences.mood).toBe(false);

    // An established record with no stored preference at all: default-on, and
    // nobody ever touched the toggle. A derived `false` would take the nav
    // entry, the dashboard widget and the settings entry away from a domain
    // holding years of rows, so the key is left exactly as it was — and
    // absence means on.
    const merged = mergeDerivedModulePreferences(
      {},
      preferences,
      new Set(["labs", "mood"]),
    );
    expect(merged).not.toHaveProperty("labs");
    expect(merged).not.toHaveProperty("mood");
    expect(merged.illness).toBe(false);
  });

  it("keeps a sensor area the person switched off by hand off", () => {
    const { preferences } = deriveOnboardingModuleDefaults(needs());
    const merged = mergeDerivedModulePreferences(
      { glucose: false },
      preferences,
      NO_DATA,
    );
    expect(merged.glucose).toBe(false);
  });

  it("keeps a stored explicit off where the domain holds rows", () => {
    const { preferences } = deriveOnboardingModuleDefaults(needs());
    // Somebody switched labs off by hand and still has old results. The flow
    // must not switch it back on, and must not restate the decision either.
    const merged = mergeDerivedModulePreferences(
      { labs: false },
      preferences,
      new Set(["labs"]),
    );
    expect(merged.labs).toBe(false);
  });

  it("still switches a domain ON when the answers name it, rows or not", () => {
    const { preferences } = deriveOnboardingModuleDefaults(
      needs({ areas: ["labs"] }),
    );
    const merged = mergeDerivedModulePreferences(
      {},
      preferences,
      new Set(["labs"]),
    );
    expect(merged.labs).toBe(true);
  });

  it("leaves the two delegated keys alone in both directions", () => {
    const { preferences } = deriveOnboardingModuleDefaults(
      needs({ areas: ["cycle"] }),
    );
    const merged = mergeDerivedModulePreferences({}, preferences, NO_DATA);
    expect(merged).not.toHaveProperty("cycle");
    expect(merged).not.toHaveProperty("coach");
  });
});
