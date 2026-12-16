/**
 * One shape for "this module is off".
 *
 * A switched-off module refuses with 403, a code from the module-disabled
 * family, and `meta.module` naming the module. The cycle gate used to answer
 * `cycle.disabled` without `meta.module`, so a client that keyed on the module
 * never learned cycle was off and kept asking. The rule now lives in one helper,
 * `moduleDisabledResponse` (`src/lib/modules/disabled-response.ts`), and this
 * file holds the tree to it from both sides:
 *
 *   - every route guard (`requireModuleEnabled` for each module key, and the
 *     cycle, illness and seizures gates that keep their historical codes)
 *     answers the shape when its module is off, and writes nothing first
 *     (the cycle gate used to create a profile row before it refused);
 *   - no server source writes a module-disabled code anywhere except as an
 *     argument to the helper or to `requireModuleEnabled`. A hand-built
 *     envelope is how the cycle gate drifted, so a new one fails here.
 *
 * The AI capability refusal (`src/lib/ai/capabilities/refusal.ts`) is its own
 * envelope with `meta.capability`; it names the module on every module reason
 * and its own envelope test pins that.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { mockAssistantSwitches } from "./helpers/assistant-switches-mock";
import { readSourceFolder, stripComments } from "./helpers/source-files";

const operatorMap: Record<string, boolean> = {};
const { createProfile } = vi.hoisted(() => ({
  createProfile: vi.fn(async () => ({ id: "cp-1" })),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: {
      findUnique: vi.fn(async () => ({
        gender: "FEMALE",
        disableCoach: false,
        modulePreferencesJson: null,
      })),
    },
    cycleProfile: { findUnique: vi.fn(async () => null) },
  },
}));
vi.mock("@/lib/modules/operator-availability", () => ({
  getOperatorModuleAvailability: vi.fn(async () => operatorMap),
}));
vi.mock("@/lib/feature-flags", () => mockAssistantSwitches());
vi.mock("@/lib/cycle/profile", () => ({
  getOrCreateCycleProfile: createProfile,
}));

import { MODULE_KEYS, requireModuleEnabled } from "@/lib/modules/gate";
import { MODULE_DISABLED_ERROR_CODE } from "@/lib/modules/disabled-response";
import {
  CYCLE_DISABLED_ERROR_CODE,
  requireCycleEnabled,
} from "@/lib/cycle/gate";
import {
  ILLNESS_DISABLED_ERROR_CODE,
  requireIllnessEnabled,
} from "@/lib/illness/gate";
import {
  SEIZURES_DISABLED_ERROR_CODE,
  requireSeizuresEnabled,
} from "@/lib/seizures/gate";

interface Envelope {
  data: unknown;
  error: string | null;
  meta?: { errorCode?: string; module?: string };
}

async function refusal(
  gate: { enabled: true } | { enabled: false; response: Response },
): Promise<{ status: number; body: Envelope }> {
  if (gate.enabled) throw new Error("gate passed while the module is off");
  return {
    status: gate.response.status,
    body: (await gate.response.json()) as Envelope,
  };
}

describe("every module guard answers the one shape", () => {
  beforeEach(() => {
    // The operator layer turns every module off, so each guard refuses.
    for (const key of MODULE_KEYS) operatorMap[key] = false;
    createProfile.mockClear();
  });

  it.each([...MODULE_KEYS])("requireModuleEnabled(%s)", async (key) => {
    const { status, body } = await refusal(
      await requireModuleEnabled("u1", key),
    );
    expect(status).toBe(403);
    expect(body.data).toBeNull();
    expect(body.meta).toEqual({
      errorCode: MODULE_DISABLED_ERROR_CODE,
      module: key,
    });
  });

  it.each([
    ["cycle", CYCLE_DISABLED_ERROR_CODE, () => requireCycleEnabled("u1", null)],
    ["illness", ILLNESS_DISABLED_ERROR_CODE, () => requireIllnessEnabled("u1")],
    [
      "seizures",
      SEIZURES_DISABLED_ERROR_CODE,
      () => requireSeizuresEnabled("u1"),
    ],
  ] as const)(
    "the %s gate keeps its code and names the module",
    async (key, code, run) => {
      const { status, body } = await refusal(await run());
      expect(status).toBe(403);
      expect(body.meta).toEqual({ errorCode: code, module: key });
      // The module check comes before any write: a refusal creates nothing.
      expect(createProfile).not.toHaveBeenCalled();
    },
  );
});

// ── Structural half ─────────────────────────────────────────────────────

/** Every code and constant that means "a module is off" on the wire. */
const MARKER =
  /errorCode\s*:\s*(?:MODULE_DISABLED_ERROR_CODE|CYCLE_DISABLED_ERROR_CODE|ILLNESS_DISABLED_ERROR_CODE|SEIZURES_DISABLED_ERROR_CODE|"(?:module|cycle|illness|seizures)\.disabled"|"[^"]*module_disabled")/g;

/** Calls whose arguments may carry a module-disabled code. */
const SANCTIONED_CALLS = ["moduleDisabledResponse(", "requireModuleEnabled("];

/** Files that own a module-disabled code outside the sanctioned calls. */
const OWNERS = new Set([
  "src/lib/modules/disabled-response.ts",
  // Its own envelope, `meta.capability` plus `meta.module`; see the header.
  "src/lib/ai/capabilities/refusal.ts",
]);

/** Cut every sanctioned call out, parenthesis-balanced. */
function withoutSanctionedCalls(source: string): {
  rest: string;
  cut: number;
} {
  let text = source;
  let cut = 0;
  for (const call of SANCTIONED_CALLS) {
    let from = 0;
    for (;;) {
      const at = text.indexOf(call, from);
      if (at === -1) break;
      // Skip the declaration itself (`function moduleDisabledResponse(`).
      if (/function\s+$/.test(text.slice(Math.max(0, at - 12), at))) {
        from = at + call.length;
        continue;
      }
      let depth = 0;
      let end = text.length;
      for (let j = at + call.length - 1; j < text.length; j++) {
        if (text[j] === "(") depth++;
        else if (text[j] === ")" && --depth === 0) {
          end = j + 1;
          break;
        }
      }
      text = text.slice(0, at) + text.slice(end);
      cut++;
      from = at;
    }
  }
  return { rest: text, cut };
}

describe("no module-disabled envelope is built by hand", () => {
  const isSource = (rel: string) =>
    !rel.includes("__tests__/") && !/\.test\.tsx?$/.test(rel);
  const files = (["src/app", "src/lib"] as const).flatMap((dir) =>
    readSourceFolder(dir, { floor: 500, include: isSource }).map(
      ([rel, text]) => ({ rel: `${dir}/${rel}`, text }),
    ),
  );

  it("finds the guards it is meant to watch", () => {
    let sanctioned = 0;
    let routesGated = 0;
    for (const { rel, text } of files) {
      sanctioned += withoutSanctionedCalls(text).cut;
      if (
        rel.startsWith("src/app/") &&
        /require(?:Module|Cycle|Illness|Seizures)Enabled\(/.test(text)
      ) {
        routesGated++;
      }
    }
    // An empty match set would make the check below pass vacuously.
    expect(sanctioned).toBeGreaterThan(100);
    expect(routesGated).toBeGreaterThan(100);
  });

  it("writes a module-disabled code only through the helper", () => {
    const offenders: string[] = [];
    let ownerHits = 0;
    for (const { rel, text } of files) {
      const { rest } = withoutSanctionedCalls(stripComments(text, rel));
      const hits = [...rest.matchAll(MARKER)].length;
      if (hits === 0) continue;
      if (OWNERS.has(rel)) ownerHits += hits;
      else offenders.push(`${rel} (${hits})`);
    }
    expect(ownerHits).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });
});
