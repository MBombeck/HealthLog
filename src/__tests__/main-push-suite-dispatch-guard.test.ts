/**
 * Every merge to `main` a workflow makes runs the `main` push suite.
 *
 * A merge made with `GITHUB_TOKEN` creates no `push` event, so a Dependabot
 * pull request merged by `gh pr merge --auto` landed on `main` without
 * Security & Quality, CodeQL or the `:edge` image. A `workflow_dispatch` made
 * with the same token does start a run, so a workflow that merges has a job
 * that waits for the merge and dispatches every workflow a push to `main`
 * starts. This guard derives that set from the triggers, so a workflow that
 * gains a `push` trigger on `main` fails here until the merging workflow
 * dispatches it too.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import YAML from "yaml";

const WORKFLOWS = join(process.cwd(), ".github", "workflows");

/**
 * Push-on-main workflows a dispatch cannot stand in for, with the reason.
 */
const EXEMPT: Record<string, string> = {
  "migration-immutability.yml":
    "diffs a push against the commit before it; a dispatch has nothing to compare, and the pull request run checked the same diff",
};

interface Step {
  run?: string;
}
interface Job {
  if?: string;
  needs?: string | string[];
  permissions?: Record<string, string> | string;
  steps?: Step[];
}
interface Workflow {
  on?: unknown;
  jobs?: Record<string, Job>;
}

function load(): Map<string, Workflow> {
  const out = new Map<string, Workflow>();
  for (const file of readdirSync(WORKFLOWS)) {
    if (!/\.ya?ml$/.test(file)) continue;
    out.set(
      file,
      YAML.parse(readFileSync(join(WORKFLOWS, file), "utf8")) as Workflow,
    );
  }
  return out;
}

function triggers(wf: Workflow): Record<string, unknown> {
  const on = wf.on;
  if (typeof on === "string") return { [on]: null };
  if (Array.isArray(on)) return Object.fromEntries(on.map((k) => [k, null]));
  return (on ?? {}) as Record<string, unknown>;
}

function pushesOnMain(wf: Workflow): boolean {
  const on = triggers(wf);
  if (!("push" in on)) return false;
  const push = (on.push ?? {}) as { branches?: string[]; tags?: string[] };
  if (!push.branches) return !push.tags;
  return push.branches.includes("main");
}

function scripts(job: Job): string {
  return (job.steps ?? []).map((s) => s.run ?? "").join("\n");
}

function needsOf(job: Job): string[] {
  if (!job.needs) return [];
  return Array.isArray(job.needs) ? job.needs : [job.needs];
}

const workflows = load();
const pushSuite = [...workflows]
  .filter(([, wf]) => pushesOnMain(wf))
  .map(([file]) => file);
const mergers = [...workflows].filter(([, wf]) =>
  Object.values(wf.jobs ?? {}).some((job) =>
    /\bgh pr merge\b/.test(scripts(job)),
  ),
);

describe("merges made by a workflow run the main push suite", () => {
  it("finds the push suite and at least one merging workflow", () => {
    expect(pushSuite.length).toBeGreaterThan(5);
    expect(pushSuite).toContain("security.yml");
    expect(pushSuite).toContain("codeql.yml");
    expect(pushSuite).toContain("edge-image.yml");
    expect(mergers.length).toBeGreaterThan(0);
  });

  it("keeps every exemption current", () => {
    for (const file of Object.keys(EXEMPT)) {
      expect(pushSuite, `${file} no longer pushes on main`).toContain(file);
    }
  });

  for (const [file, wf] of mergers) {
    it(`${file} dispatches every push workflow after its merge`, () => {
      const jobs = Object.entries(wf.jobs ?? {});
      const merging = jobs
        .filter(([, job]) => /\bgh pr merge\b/.test(scripts(job)))
        .map(([name]) => name);
      const dispatchers = jobs.filter(
        ([, job]) =>
          /\bgh workflow run\b/.test(scripts(job)) &&
          needsOf(job).some((n) => merging.includes(n)),
      );
      expect(dispatchers.length, "no job dispatches after the merge").toBe(1);
      const [, job] = dispatchers[0];
      const script = scripts(job);

      // It waits for the merge rather than dispatching on enabling it.
      expect(script).toMatch(/\bMERGED\b/);
      expect(script).toMatch(/--ref main\b/);
      expect(
        typeof job.permissions === "object" && job.permissions.actions,
      ).toBe("write");

      const dispatched = new Set(script.match(/[\w-]+\.ya?ml\b/g) ?? []);
      const missing = pushSuite.filter(
        (f) => !(f in EXEMPT) && !dispatched.has(f),
      );
      expect(missing, "push workflows the merge never runs").toEqual([]);
      for (const f of dispatched) {
        expect(workflows.has(f), `${f} does not exist`).toBe(true);
      }
    });
  }

  it("lets every dispatched push workflow be dispatched", () => {
    for (const file of pushSuite) {
      if (file in EXEMPT) continue;
      expect(
        "workflow_dispatch" in triggers(workflows.get(file)!),
        `${file} has no workflow_dispatch trigger`,
      ).toBe(true);
    }
  });

  it("does not skip a job on a dispatch that runs on a push", () => {
    const offenders: string[] = [];
    for (const file of pushSuite) {
      if (file in EXEMPT) continue;
      for (const [name, job] of Object.entries(
        workflows.get(file)!.jobs ?? {},
      )) {
        const cond = job.if ?? "";
        if (
          /event_name\s*==\s*'push'/.test(cond) &&
          !/workflow_dispatch/.test(cond)
        ) {
          offenders.push(`${file} ${name}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
