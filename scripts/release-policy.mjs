#!/usr/bin/env node
// Release calendar and content rules. One source for CI and for a local run;
// docs/contributing/release-policy.md is the prose version of this file.
//
//   node scripts/release-policy.mjs check vX.Y.Z [--now <iso|unix>] [--github-output <file>]
//        [--schedule-starts-after X.Y.Z]   (dry run of the rules against older tags)
//   node scripts/release-policy.mjs next [--now <iso|unix>]          (pnpm release:next)
//   node scripts/release-policy.mjs pr --base <rev> --head <rev> --source <branch>
//   node scripts/release-policy.mjs migrations --base <rev> --head <rev>
//   node scripts/release-policy.mjs deletions --base <rev> --head <rev> [--body-file <file>]
//   node scripts/release-policy.mjs attribution --base <rev> --head <rev> [--body-file <file>]
//   node scripts/release-policy.mjs released [--changelog <file>]
//   node scripts/release-policy.mjs baselines --base <rev> --head <rev>
//
// `check` runs in the release-policy job of docker-publish.yml. It exits 1 on
// a hard error and writes `off_schedule=true|false` to the GitHub output. An
// off-schedule tag needs an `Out of schedule:` line in its changelog section
// and the maintainer's approval on the `off-schedule-release` environment.

import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The last release before the calendar applies. Tags up to it are exempt. */
export const SCHEDULE_STARTS_AFTER = "1.49.0";
export const TIME_ZONE = "Europe/Berlin";
/** Releases ship on Saturday, when self-hosters have time to update. */
export const RELEASE_WEEKDAY = 6;
/** A Saturday window runs until this hour on Sunday morning. */
export const WINDOW_CLOSES_HOUR = 6;
export const OUT_OF_SCHEDULE_REASONS = [
  "security",
  "data loss",
  "broken install",
];
/** Headings a patch entry may carry. `Updating` and `Thanks` describe no change. */
export const PATCH_HEADINGS = ["Fixed", "Security", "Updating", "Thanks"];

const STRICT_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const FEAT_SUBJECT = /^feat(\([^)]*\))?!?:/;
const OUT_OF_SCHEDULE_PREFIX = /^Out of schedule:/m;
const OUT_OF_SCHEDULE_LINE = new RegExp(
  `^Out of schedule: (${OUT_OF_SCHEDULE_REASONS.join("|")}), (\\S.*)$`,
  "m",
);

// ── Versions ────────────────────────────────────────────────────────────

export function parseTag(tag) {
  const match = STRICT_TAG.exec(tag);
  if (!match) return null;
  return {
    tag,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    version: tag.slice(1),
  };
}

export function compareVersions(a, b) {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

// ── Calendar (all dates are Europe/Berlin calendar days) ────────────────

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const berlinFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  hourCycle: "h23",
  weekday: "short",
});

export function berlinParts(date) {
  const parts = Object.fromEntries(
    berlinFormat.formatToParts(date).map((p) => [p.type, p.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    weekday: WEEKDAYS[parts.weekday],
  };
}

/** A calendar day as a plain object; arithmetic runs on UTC noon. */
function day(year, month, dayOfMonth) {
  const d = new Date(Date.UTC(year, month - 1, dayOfMonth, 12));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
  };
}

export function addDays(d, n) {
  return day(d.year, d.month, d.day + n);
}

export function compareDays(a, b) {
  return a.year - b.year || a.month - b.month || a.day - b.day;
}

export function formatDay(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.year}-${pad(d.month)}-${pad(d.day)}`;
}

export function berlinDay(date) {
  const p = berlinParts(date);
  return day(p.year, p.month, p.day);
}

/**
 * The Saturday whose release window contains `date`, or null. A window runs
 * from Saturday 00:00 to Sunday 06:00 Europe/Berlin.
 */
export function releaseWindow(date) {
  const p = berlinParts(date);
  if (p.weekday === RELEASE_WEEKDAY) return day(p.year, p.month, p.day);
  if (p.weekday === (RELEASE_WEEKDAY + 1) % 7 && p.hour < WINDOW_CLOSES_HOUR) {
    return day(p.year, p.month, p.day - 1);
  }
  return null;
}

export function isFirstSaturday(d) {
  return d.weekday === RELEASE_WEEKDAY && d.day <= 7;
}

export function firstSaturdayOf(year, month) {
  const first = day(year, month, 1);
  return addDays(first, (RELEASE_WEEKDAY - first.weekday + 7) % 7);
}

/**
 * The first Saturday of the calendar month after the previous minor's month.
 * For a minor on a first Saturday that is the next month's first Saturday;
 * after the transition release (1.49.0, on 2026-11-23) it is 2026-12-05.
 */
export function earliestMinorDay(previousMinorDate) {
  const shipped = berlinDay(previousMinorDate);
  const nextMonth = day(shipped.year, shipped.month + 1, 1);
  return firstSaturdayOf(nextMonth.year, nextMonth.month);
}

export function nextSaturday(fromDay) {
  return addDays(fromDay, (RELEASE_WEEKDAY - fromDay.weekday + 7) % 7);
}

// ── Changelog ───────────────────────────────────────────────────────────

/** The body of `## [<name>]` up to the next `## ` heading, or null. */
export function changelogSection(text, name) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => {
    const match = /^## \[([^\]]+)\]/.exec(line);
    return match !== null && match[1] === name;
  });
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^## /.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

export function sectionHeadings(section) {
  return [...section.matchAll(/^### (.+?)\s*$/gm)].map((m) => m[1]);
}

export function foreignPatchHeadings(section) {
  return sectionHeadings(section).filter((h) => !PATCH_HEADINGS.includes(h));
}

/** { reason, sentence } for a valid line, null for none, throws on a malformed one. */
export function outOfScheduleLine(section) {
  if (!OUT_OF_SCHEDULE_PREFIX.test(section)) return null;
  const match = OUT_OF_SCHEDULE_LINE.exec(section);
  if (!match) {
    throw new Error(
      `Malformed out-of-schedule line. Write "Out of schedule: <${OUT_OF_SCHEDULE_REASONS.join(" | ")}>, <one sentence>".`,
    );
  }
  return { reason: match[1], sentence: match[2].trim() };
}

export function unreleasedEntries(text) {
  const section = changelogSection(text, "Unreleased");
  if (section === null) return 0;
  return section.split("\n").filter((line) => /^- /.test(line)).length;
}

/**
 * A released section is compared with its tag from this version on. Older
 * sections were edited after their tag (1.49.1 among them), before anything
 * held them still; freezing them now would only enshrine that drift.
 */
export const FROZEN_CHANGELOG_FROM = "1.50.0";

/** `## [<version>]` heading line plus its body, or null. */
export function releasedSection(text, version) {
  const body = changelogSection(text, version);
  if (body === null) return null;
  const heading = text
    .split(/\r?\n/)
    .find((line) => line.startsWith(`## [${version}]`));
  return `${heading}\n${body}`;
}

/** Versions of `## [X.Y.Z]` sections at or after FROZEN_CHANGELOG_FROM. */
export function frozenVersions(text) {
  const floor = parseTag(`v${FROZEN_CHANGELOG_FROM}`);
  return [...text.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)]
    .map((m) => parseTag(`v${m[1]}`))
    .filter((v) => v !== null && compareVersions(v, floor) >= 0)
    .map((v) => v.version);
}

/** Lines the tagged section has and the current one lacks (`-`), and the reverse (`+`). */
export function sectionDrift(tagged, current) {
  const count = (text) => {
    const counts = new Map();
    for (const line of text.split("\n")) {
      counts.set(line, (counts.get(line) ?? 0) + 1);
    }
    return counts;
  };
  const a = count(tagged);
  const b = count(current);
  const drift = [];
  for (const [line, n] of a) {
    for (let i = b.get(line) ?? 0; i < n; i++) drift.push(`- ${line}`);
  }
  for (const [line, n] of b) {
    for (let i = a.get(line) ?? 0; i < n; i++) drift.push(`+ ${line}`);
  }
  if (drift.length === 0 && tagged !== current) drift.push("~ line order");
  return drift;
}

export function isFeatSubject(subject) {
  return FEAT_SUBJECT.test(subject);
}

// ── Rules ───────────────────────────────────────────────────────────────

/**
 * Judge one release tag.
 *
 * @param {object} input
 * @param {string} input.tag            the tag being released
 * @param {Date}   input.now            when it was pushed
 * @param {{name: string, date: Date}[]} input.tags  every tag in the repository
 * @param {string} input.changelog      CHANGELOG.md at the tag
 * @param {string[]} input.commitSubjects  non-merge subjects since the previous tag
 * @param {string} [input.scheduleStartsAfter]  override for a dry run against old tags
 * @returns {{ errors: string[], violations: string[], offSchedule: boolean, notes: string[] }}
 */
export function evaluateRelease({
  tag,
  now,
  tags,
  changelog,
  commitSubjects,
  scheduleStartsAfter = SCHEDULE_STARTS_AFTER,
}) {
  const errors = [];
  const violations = [];
  const notes = [];
  const result = () => ({
    errors,
    violations,
    notes,
    offSchedule: errors.length === 0 && violations.length > 0,
  });

  const current = parseTag(tag);
  if (!current) {
    errors.push(`'${tag}' is not a strict vMAJOR.MINOR.PATCH tag.`);
    return result();
  }

  const released = tags
    .map((t) => ({ ...parseTag(t.name), date: t.date }))
    .filter((t) => t.tag !== undefined && t.tag !== tag);
  const earlier = released
    .filter((t) => compareVersions(t, current) < 0)
    .sort(compareVersions);
  const later = released
    .filter((t) => compareVersions(t, current) > 0)
    .sort(compareVersions);
  if (later.length > 0) {
    // Publishing moves `:latest` and `:X.Y` to this tag. A re-run of an old
    // publish would hand every host an older image for a newer database.
    errors.push(
      `${later.at(-1).tag} is already released; publishing ${tag} again would move :latest back.`,
    );
    return result();
  }
  const previous = earlier.at(-1);
  if (!previous) {
    // A rule that finds nothing to compare against must not pass.
    errors.push(`No release tag before ${tag}. The calendar check needs one.`);
    return result();
  }
  notes.push(`Previous release: ${previous.tag}.`);

  if (compareVersions(current, parseTag(`v${scheduleStartsAfter}`)) <= 0) {
    notes.push(
      `${tag} is not after v${scheduleStartsAfter}, the last release before the calendar. No calendar check.`,
    );
    return result();
  }

  const section = changelogSection(changelog, current.version);
  if (section === null) {
    errors.push(`CHANGELOG.md has no "## [${current.version}]" section.`);
    return result();
  }

  const window = releaseWindow(now);
  const isMinor = current.patch === 0;
  const previousMinor = earlier.filter((t) => t.patch === 0).at(-1);
  if (!previousMinor) {
    errors.push(
      `No minor release tag before ${tag}. The calendar check needs one.`,
    );
    return result();
  }
  const minorDue = earliestMinorDay(previousMinor.date);

  if (!window) {
    violations.push(
      `${formatDay(berlinDay(now))} is not inside a Saturday release window (Saturday 00:00 to Sunday 0${WINDOW_CLOSES_HOUR}:00 ${TIME_ZONE}).`,
    );
  } else if (isMinor) {
    if (!isFirstSaturday(window)) {
      violations.push(
        `A minor release ships on the first Saturday of a month; ${formatDay(window)} is not one.`,
      );
    } else if (compareDays(window, minorDue) < 0) {
      violations.push(
        `The next minor after ${previousMinor.tag} is due on ${formatDay(minorDue)}, not ${formatDay(window)}.`,
      );
    }
  } else if (isFirstSaturday(window) && compareDays(window, minorDue) >= 0) {
    violations.push(
      `${formatDay(window)} is the minor release's Saturday; a patch takes another Saturday.`,
    );
  }

  if (window) {
    const sameWindow = released.filter((t) => {
      const other = releaseWindow(t.date);
      return other !== null && compareDays(other, window) === 0;
    });
    if (sameWindow.length > 0) {
      violations.push(
        `${sameWindow.map((t) => t.tag).join(", ")} already shipped in the window of ${formatDay(window)}; one release per Saturday.`,
      );
    }
  }

  if (!isMinor) {
    const feats = commitSubjects.filter(isFeatSubject);
    if (feats.length > 0) {
      violations.push(
        `A patch carries fixes only, but ${previous.tag}..${tag} has ${feats.length} feat commit(s): ${feats.join(" | ")}`,
      );
    }
    const foreign = foreignPatchHeadings(section);
    if (foreign.length > 0) {
      violations.push(
        `A patch changelog entry has only ${PATCH_HEADINGS.map((h) => `### ${h}`).join(", ")}; found ${foreign.map((h) => `### ${h}`).join(", ")}.`,
      );
    }
  }

  let line = null;
  try {
    line = outOfScheduleLine(section);
  } catch (error) {
    errors.push(error.message);
    return result();
  }
  if (violations.length > 0) {
    if (!line) {
      errors.push(
        `${tag} breaks the release calendar and its changelog section has no "Out of schedule: <${OUT_OF_SCHEDULE_REASONS.join(" | ")}>, <one sentence>" line.`,
      );
    } else {
      notes.push(`Out of schedule (${line.reason}): ${line.sentence}`);
    }
  }
  return result();
}

/**
 * Judge a pull request to main. Only a minor's branch, `release/vX.Y.0`, may
 * bring features; a branch named after a patch is a fix branch like any other.
 */
export function evaluatePullRequest({ source, commitSubjects, changelog }) {
  const errors = [];
  if (/^release\/v\d+\.\d+\.0$/.test(source)) {
    return {
      errors,
      notes: [`${source} is a release branch; features are expected.`],
    };
  }
  const feats = commitSubjects.filter(isFeatSubject);
  if (feats.length > 0) {
    errors.push(
      `main is the fix line. ${feats.length} feat commit(s) belong on the current release/vX.Y.0 branch: ${feats.join(" | ")}`,
    );
  }
  const unreleased =
    changelog === null ? null : changelogSection(changelog, "Unreleased");
  if (unreleased !== null) {
    const foreign = foreignPatchHeadings(unreleased);
    if (foreign.length > 0) {
      errors.push(
        `"## [Unreleased]" on main takes ${PATCH_HEADINGS.map((h) => `### ${h}`).join(", ")} only; ${foreign.map((h) => `### ${h}`).join(", ")} belongs on the current release/vX.Y.0 branch.`,
      );
    }
  }
  return { errors, notes: [] };
}

/** What `pnpm release:next` prints. */
/**
 * The release tag is annotated and signed. With `tag.gpgsign` set, a bare
 * `git tag vX.Y.Z` stops at "no tag message", and the tag ruleset allows no
 * delete and no move, so the command is printed in full rather than recalled.
 */
export function tagCommand(tag) {
  return `Tag the release commit on main as an annotated, signed tag, then push it: git tag -s -m "${tag}" ${tag} <sha> && git push origin ${tag}`;
}

export function describeNext({ now, tags, changelog }) {
  const stable = tags
    .map((t) => ({ ...parseTag(t.name), date: t.date }))
    .filter((t) => t.tag !== undefined)
    .sort(compareVersions);
  const latest = stable.at(-1);
  if (!latest) return ["No release tag found."];
  const lines = [
    `Latest release: ${latest.tag} (${formatDay(berlinDay(latest.date))}).`,
  ];

  if (compareVersions(latest, parseTag(`v${SCHEDULE_STARTS_AFTER}`)) < 0) {
    lines.push(
      `Next release: v${SCHEDULE_STARTS_AFTER}, the last one before the calendar. It ships when its planned work is done and green, on any day.`,
    );
    lines.push(
      "After it, the first minor is on the first Saturday of the next calendar month.",
      tagCommand(`v${SCHEDULE_STARTS_AFTER}`),
    );
    return lines;
  }

  const previousMinor = stable.filter((t) => t.patch === 0).at(-1);
  const minorDue = earliestMinorDay(previousMinor.date);
  const nextMinor = `v${latest.major}.${latest.minor + 1}.0`;
  const today = berlinDay(now);
  const window = releaseWindow(now);
  const shippedThisWindow =
    window !== null &&
    stable.some((t) => {
      const other = releaseWindow(t.date);
      return other !== null && compareDays(other, window) === 0;
    });
  const searchFrom =
    window && !shippedThisWindow ? window : addDays(window ?? today, 1);
  let patchDay = nextSaturday(searchFrom);
  if (compareDays(patchDay, minorDue) === 0) patchDay = addDays(patchDay, 7);

  const entries = unreleasedEntries(changelog);
  const nextPatch = `v${latest.major}.${latest.minor}.${latest.patch + 1}`;
  lines.push(
    entries > 0
      ? `Next patch: ${nextPatch} on Saturday ${formatDay(patchDay)}, ${entries} entr${entries === 1 ? "y" : "ies"} under Unreleased.`
      : `Next patch: nothing under Unreleased, so no patch is due (earliest Saturday ${formatDay(patchDay)}).`,
  );
  lines.push(
    `Next minor: ${nextMinor} on Saturday ${formatDay(minorDue)}, with whatever is done and green on release/${nextMinor} by then.`,
  );

  if (window && !shippedThisWindow && compareDays(window, minorDue) === 0) {
    lines.push(`Today: release day for ${nextMinor}.`, tagCommand(nextMinor));
  } else if (window && !shippedThisWindow && entries > 0) {
    lines.push(`Today: release day for ${nextPatch}.`, tagCommand(nextPatch));
  } else {
    lines.push(
      "Today: not a release day. Stop here; a tag today needs an out-of-schedule reason and approval.",
    );
  }
  return lines;
}

// ── Migrations ──────────────────────────────────────────────────────────

export const MIGRATIONS_DIR = "prisma/migrations/";

/**
 * A merged migration is never edited, renamed or deleted; only new files
 * may appear. A database that ran a nightly of `release/vX.Y.0`, or an
 * `:edge` of `main`, has applied the branch's migrations already, and Prisma
 * refuses to start against a migration whose checksum changed since.
 *
 * @param {string} nameStatus  `git diff --name-status --no-renames` output
 * @returns {string[]} one line per offending change
 */
export function migrationEdits(nameStatus) {
  return nameStatus
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [status, ...paths] = line.split("\t");
      return { status, path: paths.at(-1) ?? "" };
    })
    .filter(({ path }) => path.startsWith(MIGRATIONS_DIR))
    .filter(({ status }) => status !== "A")
    .map(({ status, path }) => {
      const verb =
        { M: "modified", D: "deleted", T: "changed in type" }[status[0]] ??
        `changed (${status})`;
      return `${path} ${verb}`;
    });
}

// ── Deleted base files ──────────────────────────────────────────────────

/** Where a pull request may not delete a file without naming it. */
export const GUARDED_PREFIXES = [
  ".github/workflows/",
  "scripts/",
  "prisma/migrations/",
  "docs/",
];

/**
 * The paths a pull request body names on `Removes:` lines. A line may name
 * several paths, separated by commas or spaces; backticks are ignored. A
 * path ending in `/` names everything below it.
 *
 * @param {string} body
 * @returns {string[]}
 */
export function namedRemovals(body) {
  const names = [];
  for (const line of (body ?? "").split(/\r?\n/)) {
    const match = /^\s*(?:[-*]\s+)?Removes:\s*(.*)$/.exec(line);
    if (!match) continue;
    for (const part of match[1].split(/[\s,]+/)) {
      const name = part.replace(/`/g, "").replace(/^\.\//, "").trim();
      if (name) names.push(name);
    }
  }
  return names;
}

/**
 * Files under a guarded prefix that the head deleted while the base still
 * has them, minus the ones the body names. A branch that was rebuilt from a
 * stale copy deletes whatever landed on the base after it was cut, and a
 * green test run does not notice a test file that is gone.
 *
 * @param {string} nameStatus  `git diff --name-status base...head` output
 * @param {string[]} removals  paths named on `Removes:` lines
 * @param {(path: string) => boolean} onBase  whether the base has the path
 * @returns {string[]} the unnamed deletions
 */
export function unnamedDeletions(nameStatus, removals, onBase = () => true) {
  const named = (path) =>
    removals.some((name) =>
      name.endsWith("/") ? path.startsWith(name) : path === name,
    );
  return nameStatus
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [status, ...paths] = line.split("\t");
      return { status, path: paths[0] ?? "" };
    })
    .filter(({ status }) => status === "D")
    .map(({ path }) => path)
    .filter((path) =>
      GUARDED_PREFIXES.some((prefix) => path.startsWith(prefix)),
    )
    .filter((path) => onBase(path))
    .filter((path) => !named(path));
}

// ── Ratchet baselines only go down ──────────────────────────────────────

/**
 * The size ratchet's baselines (src/__tests__/source-size-ratchet.test.ts)
 * and the cap each one records excess over. Keys are paths under `src/`; a
 * function key is `file :: name`.
 */
export const SIZE_BASELINES = [
  { path: "src/__tests__/baselines/source-file-lines.json", cap: 800 },
  { path: "src/__tests__/baselines/source-function-lines.json", cap: 200 },
];

/**
 * Every ratchet baseline under this folder is checked, whichever guard
 * writes it: a baseline added later is covered without a change here.
 */
export const RATCHET_DIR = "src/__tests__/baselines";

/**
 * Baselines kept outside that folder. Each map is per page: a new key is a
 * new page, allowed only when the page did not exist on the base and the
 * file's reason text (`comment`) gained a sentence naming it.
 */
export const PAGE_BUDGETS = [
  {
    path: "bundle-budget.json",
    map: "routeBaselineKbGz",
    comment: "$comment",
  },
  { path: "e2e/text-budgets.json", map: "pages", comment: "about" },
  {
    path: "e2e/text-budgets.json",
    map: "explainers",
    comment: "aboutExplainers",
  },
  // Each page holds `{ budget, target }`; the ceiling is `budget`.
  {
    path: "e2e/mobile-height-budgets.json",
    map: "pages",
    comment: "about",
    field: "budget",
  },
];

/** A page map with each entry narrowed to `field` when the entries are objects. */
function pageValues(map, field) {
  if (!field) return map;
  return Object.fromEntries(
    Object.entries(map).map(([key, entry]) => [key, entry?.[field]]),
  );
}

/** Per-file allowances counted by lint rules, in the ratchet shape. */
export const LINT_ALLOWANCES = [
  "eslint-plugins/healthlog/allowances/no-free-hint.json",
];

/**
 * Entries of a size baseline that the head raised, or added for a file the
 * base already has. A new file may start with an entry only at or below the
 * cap. Lowering or removing an entry is the point of the ratchet.
 *
 * @param {Record<string, number>} base  `entries` on the base
 * @param {Record<string, number>} head  `entries` on the head
 * @param {number} cap
 * @param {(file: string) => boolean} fileOnBase  whether `src/<file>` exists on the base
 * @returns {{ compared: number, raised: string[] }} `compared` counts the
 *   entries present on both sides; zero means the base was not read.
 */
export function baselineRaises(base, head, cap, fileOnBase) {
  const raised = [];
  let compared = 0;
  for (const [key, value] of Object.entries(head)) {
    if (key in base) {
      compared += 1;
      if (value > base[key])
        raised.push(`${key}: ${base[key]} -> ${value} (raised)`);
      continue;
    }
    const file = key.split(" :: ")[0];
    if (fileOnBase(file))
      raised.push(`${key}: new entry ${value} for a file the base already has`);
    else if (value > cap)
      raised.push(
        `${key}: new file starts at ${value}, over the cap of ${cap}`,
      );
  }
  return { compared, raised };
}

/**
 * A count ratchet (`as never` per test file, `safeJson` per route, …): every
 * key is an offender, so a new key is a new offender and a higher value a
 * grown one. Both are refused; lowering or removing is the point.
 *
 * @param {Record<string, number>} base
 * @param {Record<string, number>} head
 * @returns {{ compared: number, raised: string[] }}
 */
export function countRaises(base, head) {
  const raised = [];
  let compared = 0;
  for (const [key, value] of Object.entries(head)) {
    if (!(key in base)) {
      raised.push(`${key}: new entry ${value}`);
      continue;
    }
    compared += 1;
    if (value > base[key])
      raised.push(`${key}: ${base[key]} -> ${value} (raised)`);
  }
  return { compared, raised };
}

/**
 * The import-cycle baseline: the back-edge count may not rise, and every
 * strongly connected component on the head must sit inside one the base
 * already has. A new component, or one that gained a member, is a new cycle.
 *
 * @param {{ cycles: number, components: string[][] }} base
 * @param {{ cycles: number, components: string[][] }} head
 * @returns {{ compared: number, raised: string[] }}
 */
export function cycleRaises(base, head) {
  const raised = [];
  if (head.cycles > base.cycles)
    raised.push(`cycles: ${base.cycles} -> ${head.cycles} (raised)`);
  for (const component of head.components) {
    const known = base.components.some((b) =>
      component.every((member) => b.includes(member)),
    );
    if (!known) raised.push(`new or grown cycle: ${component.join(", ")}`);
  }
  return { compared: 1 + base.components.length, raised };
}

/**
 * The route a page key names: `/admin/[section]/page` and `/admin/backups`
 * both name a route; the bundle keys end in `/page`, the text budgets do not.
 */
export function pageRoute(key) {
  return key.replace(/\/page$/, "") || "/";
}

/**
 * Whether a route is served by an app-router page file: `[x]` matches one
 * segment, `[...x]` one or more, `[[...x]]` none or more, and a route group
 * `(x)` is not part of the URL.
 *
 * @param {string[]} pageFiles  paths under `src/app/` ending in `/page.<ext>`
 * @param {string} route
 */
export function routeHasPage(pageFiles, route) {
  const want = route.split("/").filter(Boolean);
  return pageFiles.some((file) => {
    const pattern = file
      .replace(/^src\/app\/?/, "")
      .replace(/\/?page\.[a-z]+$/, "")
      .split("/")
      .filter((seg) => seg && !/^\(.*\)$/.test(seg));
    const match = (i, j) => {
      if (i === pattern.length) return j === want.length;
      const seg = pattern[i];
      if (/^\[\[\.\.\..+\]\]$/.test(seg)) return true;
      if (/^\[\.\.\..+\]$/.test(seg)) return j < want.length;
      if (j === want.length) return false;
      if (/^\[.+\]$/.test(seg) || seg === want[j]) return match(i + 1, j + 1);
      return false;
    };
    return match(0, 0);
  });
}

/**
 * A per-page budget map: no page goes up. A key the base lacks is a new
 * page, allowed only when no page served that route on the base and the
 * reason text gained a mention of it in this change.
 *
 * @param {Record<string, number>} base
 * @param {Record<string, number>} head
 * @param {{ addedReason: string, pageOnBase: (route: string) => boolean }} context
 * @returns {{ compared: number, raised: string[] }}
 */
export function pageRaises(base, head, { addedReason, pageOnBase }) {
  const raised = [];
  let compared = 0;
  for (const [key, value] of Object.entries(head)) {
    if (key in base) {
      compared += 1;
      if (value > base[key])
        raised.push(`${key}: ${base[key]} -> ${value} (raised)`);
      continue;
    }
    const route = pageRoute(key);
    if (pageOnBase(route))
      raised.push(`${key}: new entry ${value} for a page the base already has`);
    else if (!addedReason.includes(route))
      raised.push(
        `${key}: new page without a reason; name ${route} in the file's comment`,
      );
  }
  return { compared, raised };
}

/** The text the head added to a reason field: all of it when rewritten. */
export function addedText(base, head) {
  const before = typeof base === "string" ? base : "";
  const after = typeof head === "string" ? head : "";
  return before && after.includes(before) ? after.replace(before, "") : after;
}

/**
 * Check every ratchet baseline the base has against the head.
 *
 * @param {{
 *   read: (rev: "base" | "head", path: string) => unknown,
 *   list: (dir: string) => string[],
 *   fileOnBase: (path: string) => boolean,
 *   pageFiles: string[],
 * }} repo  `read` returns the parsed JSON, or undefined when the file is
 *   missing or does not parse; `list` names the base's files in a folder;
 *   `pageFiles` are the base's app-router page files.
 * @returns {{ compared: number, raised: string[], errors: string[] }}
 */
export function checkBaselines(repo) {
  const raised = [];
  const errors = [];
  let compared = 0;
  const take = (path, result) => {
    compared += result.compared;
    for (const line of result.raised) raised.push(`${path}: ${line}`);
  };
  const isMap = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  const caps = new Map(SIZE_BASELINES.map(({ path, cap }) => [path, cap]));

  const ratchets = repo
    .list(RATCHET_DIR)
    .filter((path) => path.endsWith(".json"));
  for (const path of [...ratchets, ...LINT_ALLOWANCES]) {
    const base = repo.read("base", path);
    if (base === undefined) {
      // A lint allowance file that is new with this change has no base yet.
      if (!LINT_ALLOWANCES.includes(path))
        errors.push(`Cannot read ${path} on the base.`);
      continue;
    }
    const head = repo.read("head", path);
    if (isMap(base.entries)) {
      const headEntries = isMap(head?.entries) ? head.entries : {};
      take(
        path,
        caps.has(path)
          ? baselineRaises(base.entries, headEntries, caps.get(path), (file) =>
              repo.fileOnBase(`src/${file}`),
            )
          : countRaises(base.entries, headEntries),
      );
    } else if (
      typeof base.cycles === "number" &&
      Array.isArray(base.components)
    ) {
      take(
        path,
        cycleRaises(base, {
          cycles: typeof head?.cycles === "number" ? head.cycles : 0,
          components: Array.isArray(head?.components) ? head.components : [],
        }),
      );
    } else {
      errors.push(
        `${path} has no shape this check knows (entries, or cycles and components). Teach scripts/release-policy.mjs before adding it.`,
      );
    }
  }

  for (const { path, map, comment, field } of PAGE_BUDGETS) {
    const base = repo.read("base", path);
    if (!isMap(base?.[map])) {
      errors.push(`Cannot read ${map} in ${path} on the base.`);
      continue;
    }
    const head = repo.read("head", path);
    take(
      `${path} ${map}`,
      pageRaises(
        pageValues(base[map], field),
        pageValues(isMap(head?.[map]) ? head[map] : {}, field),
        {
          addedReason: addedText(base[comment], head?.[comment]),
          pageOnBase: (route) => routeHasPage(repo.pageFiles, route),
        },
      ),
    );
  }
  return { compared, raised, errors };
}

// ── CLI ─────────────────────────────────────────────────────────────────

export function parseNow(value) {
  if (value === undefined || value === "") return new Date();
  const date = /^\d+$/.test(value)
    ? new Date(Number(value) * 1000)
    : new Date(value);
  if (Number.isNaN(date.getTime()))
    throw new Error(`Cannot read --now '${value}'.`);
  return date;
}

/**
 * Coding tools that sign their work, by the names they sign with. A
 * co-author trailer naming one is refused even under a GitHub noreply
 * address, which some of them commit from.
 */
const TOOL_NAMES =
  /\b(claude|anthropic|openai|chatgpt|gpt-?\d|copilot|cursor|codex|gemini|devin|aider|windsurf|codeium|tabnine|cody)\b/i;
const GENERATOR_LINE = /^[^\p{L}\p{N}]*Generated (with|by)\s/iu;
const SESSION_TRAILER = /^[A-Za-z]+-Session:/i;
const CO_AUTHOR = /^Co-authored-by:/i;
const NOREPLY_ADDRESS = /<[^<>\s]+@users\.noreply\.github\.com>\s*$/i;
const TOOL_SIGN_OFF = new RegExp(
  `\\b(generated|drafted|written|created|made|authored)\\s+(with|by|using|in)\\s+(the\\s+)?${TOOL_NAMES.source}`,
  "i",
);

/**
 * The lines of a commit message or pull request body that credit a coding
 * tool: a generator line, a `<Word>-Session:` trailer, a sign-off such as
 * "drafted with <tool>", or a co-author trailer that names a tool, or that
 * is neither a contributor under a GitHub noreply address (Dependabot
 * included) nor the maintainer's own address. GitHub writes the maintainer
 * as co-author when it squashes a pull request whose branch the maintainer
 * updated, so that trailer is a person, not a tool. The local `commit-msg`
 * hook in lefthook.yml refuses the same; CI runs this for the commits a fork
 * brings in, which never ran the hook.
 *
 * @param {string} text
 * @param {{ maintainerEmail?: string }} [options]
 * @returns {string[]}
 */
export function attributionLines(text, { maintainerEmail } = {}) {
  const self = maintainerEmail?.trim().toLowerCase();
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => {
      if (CO_AUTHOR.test(line)) {
        if (TOOL_NAMES.test(line)) return true;
        if (NOREPLY_ADDRESS.test(line)) return false;
        const address = /<([^<>\s]+)>\s*$/.exec(line)?.[1].toLowerCase();
        return !self || address !== self;
      }
      return (
        GENERATOR_LINE.test(line) ||
        SESSION_TRAILER.test(line) ||
        TOOL_SIGN_OFF.test(line)
      );
    });
}

/**
 * The maintainer's address, read from the repository rather than written
 * down: the most frequent author address in the last 2000 commits of the
 * base. Returns undefined when the base has no history to read.
 *
 * @param {string} base
 * @param {string} cwd
 * @returns {string | undefined}
 */
export function maintainerEmailOf(base, cwd) {
  const counts = new Map();
  for (const address of git(["log", "-n", "2000", "--format=%ae", base], cwd)
    .split("\n")
    .map((line) => line.trim().toLowerCase())
    .filter(Boolean)) {
    counts.set(address, (counts.get(address) ?? 0) + 1);
  }
  let best;
  for (const [address, count] of counts) {
    if (!best || count > best[1]) best = [address, count];
  }
  return best?.[0];
}

function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    // A release pull request carries a month of commit messages, well past
    // the 1 MiB default.
    maxBuffer: 256 * 1024 * 1024,
  });
}

/**
 * An annotated tag carries its own time (the tagger date), which is when the
 * release was made. A lightweight tag (every tag up to v1.48.5) has none; the
 * tagged commit's date stands in. `creatordate` picks whichever applies.
 */
export function readTags(cwd) {
  return git(
    [
      "for-each-ref",
      "refs/tags",
      "--format=%(refname:short)%09%(creatordate:iso-strict)",
    ],
    cwd,
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, date] = line.split("\t");
      return { name, date: new Date(date) };
    });
}

function readSubjects(range, cwd) {
  return git(["log", "--no-merges", "--format=%s", range], cwd)
    .split("\n")
    .filter(Boolean);
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      flags[argv[i].slice(2)] = argv[i + 1];
      i++;
    } else {
      positional.push(argv[i]);
    }
  }
  return { positional, flags };
}

export function main(
  argv,
  { cwd = process.cwd(), log = console.log, error = console.error } = {},
) {
  const { positional, flags } = parseArgs(argv);
  const [command, tagArg] = positional;
  const changelogPath = flags.changelog ?? "CHANGELOG.md";

  if (command === "check") {
    if (!tagArg) {
      error(
        "Usage: release-policy.mjs check vX.Y.Z [--now <iso|unix>] [--github-output <file>]",
      );
      return 2;
    }
    const tags = readTags(cwd);
    const current = parseTag(tagArg);
    const previous = current
      ? tags
          .map((t) => parseTag(t.name))
          .filter((t) => t && compareVersions(t, current) < 0)
          .sort(compareVersions)
          .at(-1)
      : undefined;
    const outcome = evaluateRelease({
      tag: tagArg,
      now: parseNow(flags.now),
      tags,
      changelog: readFileSync(resolve(cwd, changelogPath), "utf8"),
      commitSubjects: previous
        ? readSubjects(`${previous.tag}..${tagArg}`, cwd)
        : [],
      scheduleStartsAfter: flags["schedule-starts-after"],
    });
    for (const note of outcome.notes) log(note);
    for (const violation of outcome.violations)
      log(`Off schedule: ${violation}`);
    for (const message of outcome.errors) error(`::error::${message}`);
    const output = flags["github-output"];
    if (output && outcome.errors.length === 0) {
      appendFileSync(output, `off_schedule=${outcome.offSchedule}\n`);
    }
    if (outcome.errors.length > 0) return 1;
    log(
      outcome.offSchedule
        ? `${tagArg} is out of schedule; publishing waits for approval on the off-schedule-release environment.`
        : `${tagArg} passes the release policy without approval.`,
    );
    return 0;
  }

  if (command === "next") {
    let changelog = "";
    try {
      changelog = readFileSync(resolve(cwd, changelogPath), "utf8");
    } catch {
      changelog = "";
    }
    for (const line of describeNext({
      now: parseNow(flags.now),
      tags: readTags(cwd),
      changelog,
    })) {
      log(line);
    }
    return 0;
  }

  if (command === "pr") {
    if (!flags.base || !flags.head || flags.source === undefined) {
      error(
        "Usage: release-policy.mjs pr --base <rev> --head <rev> --source <branch>",
      );
      return 2;
    }
    let changelog = null;
    try {
      changelog = git(["show", `${flags.head}:${changelogPath}`], cwd);
    } catch {
      changelog = null;
    }
    const outcome = evaluatePullRequest({
      source: flags.source,
      commitSubjects: readSubjects(`${flags.base}..${flags.head}`, cwd),
      changelog,
    });
    for (const note of outcome.notes) log(note);
    for (const message of outcome.errors) error(`::error::${message}`);
    if (outcome.errors.length > 0) return 1;
    log("Pull request follows the release policy.");
    return 0;
  }

  if (command === "migrations") {
    if (!flags.base || !flags.head) {
      error("Usage: release-policy.mjs migrations --base <rev> --head <rev>");
      return 2;
    }
    // Three dots: what the head added since it left the base, so a base
    // that moved on (a merged main) does not count as the head's edit.
    const edits = migrationEdits(
      git(
        [
          "diff",
          "--name-status",
          "--no-renames",
          `${flags.base}...${flags.head}`,
          "--",
          MIGRATIONS_DIR,
        ],
        cwd,
      ),
    );
    for (const edit of edits) {
      error(
        `::error::${edit}. A merged migration is never changed: a database on :edge or :nightly has applied it, and Prisma refuses to start when its checksum differs. Add a new migration instead.`,
      );
    }
    if (edits.length > 0) return 1;
    log("Migrations: only new files.");
    return 0;
  }

  if (command === "deletions") {
    if (!flags.base || !flags.head) {
      error(
        "Usage: release-policy.mjs deletions --base <rev> --head <rev> [--body-file <file>]",
      );
      return 2;
    }
    const body = flags["body-file"]
      ? readFileSync(resolve(cwd, flags["body-file"]), "utf8")
      : "";
    // Three dots: what the head did since it left the base. No rename
    // detection: git guesses renames by similarity, so a deleted file could
    // pass as moved into any new file of similar shape. A move names its old
    // path like any other removal.
    const nameStatus = git(
      [
        "diff",
        "--name-status",
        "--no-renames",
        `${flags.base}...${flags.head}`,
        "--",
        ...GUARDED_PREFIXES,
      ],
      cwd,
    );
    const onBase = (path) => {
      try {
        git(["cat-file", "-e", `${flags.base}:${path}`], cwd);
        return true;
      } catch {
        return false;
      }
    };
    const deletions = unnamedDeletions(nameStatus, namedRemovals(body), onBase);
    for (const path of deletions) {
      error(
        `::error::${path} is deleted, and the base branch still has it. If the deletion is intended, add a line \`Removes: ${path}\` to the pull request body; otherwise rebase on the base and restore the file.`,
      );
    }
    if (deletions.length > 0) return 1;
    log("Deletions: none unnamed.");
    return 0;
  }

  if (command === "attribution") {
    if (!flags.base || !flags.head) {
      error(
        "Usage: release-policy.mjs attribution --base <rev> --head <rev> [--body-file <file>]",
      );
      return 2;
    }
    let found = 0;
    const maintainerEmail = maintainerEmailOf(flags.base, cwd);
    // Every commit the head brings, merges included: a merge text carries
    // whatever its author wrote.
    const history = git(
      ["log", "--format=%H%x00%B%x1e", `${flags.base}..${flags.head}`],
      cwd,
    );
    for (const record of history.split("\x1e")) {
      const [sha, message] = record.replace(/^\n/, "").split("\0");
      if (!sha || message === undefined) continue;
      for (const line of attributionLines(message, { maintainerEmail })) {
        found += 1;
        error(
          `::error::Commit ${sha.slice(0, 9)} credits a coding tool: "${line}". Commits carry no tooling attribution; reword the commit (or squash the pull request with a clean message).`,
        );
      }
    }
    if (flags["body-file"]) {
      const body = readFileSync(resolve(cwd, flags["body-file"]), "utf8");
      for (const line of attributionLines(body, { maintainerEmail })) {
        found += 1;
        error(
          `::error::The pull request body credits a coding tool: "${line}". Edit the body; the check runs again.`,
        );
      }
    }
    if (found > 0) return 1;
    log("Attribution: none.");
    return 0;
  }

  if (command === "released") {
    const text = readFileSync(resolve(cwd, changelogPath), "utf8");
    const tags = new Set(readTags(cwd).map((t) => t.name));
    let compared = 0;
    let edited = 0;
    for (const version of frozenVersions(text)) {
      if (!tags.has(`v${version}`)) continue;
      const tagged = releasedSection(
        git(["show", `v${version}:CHANGELOG.md`], cwd),
        version,
      );
      if (tagged === null) continue;
      compared += 1;
      const drift = sectionDrift(tagged, releasedSection(text, version));
      if (drift.length === 0) continue;
      edited += 1;
      error(
        `::error::## [${version}] differs from its tag v${version}. A released section stays as it shipped; put the change under ## [Unreleased].`,
      );
      for (const line of drift.slice(0, 20)) error(`  ${line.slice(0, 160)}`);
      if (drift.length > 20) error(`  ... ${drift.length - 20} more`);
    }
    if (compared === 0) {
      error(
        "::error::No released changelog section was compared. Fetch the tags (fetch-depth: 0); a check that compares nothing proves nothing.",
      );
      return 1;
    }
    if (edited > 0) return 1;
    log(`Released changelog sections: ${compared} unchanged since their tags.`);
    return 0;
  }

  if (command === "baselines") {
    if (!flags.base || !flags.head) {
      error("Usage: release-policy.mjs baselines --base <rev> --head <rev>");
      return 2;
    }
    const revs = { base: flags.base, head: flags.head };
    const lines = (args) => git(args, cwd).split("\n").filter(Boolean);
    const result = checkBaselines({
      // A baseline that is missing or does not parse reads as undefined;
      // on the base that is an error, since comparing against nothing
      // would pass everything.
      read: (rev, path) => {
        try {
          return JSON.parse(git(["show", `${revs[rev]}:${path}`], cwd));
        } catch {
          return undefined;
        }
      },
      list: (dir) => lines(["ls-tree", "--name-only", flags.base, `${dir}/`]),
      fileOnBase: (path) => {
        try {
          git(["cat-file", "-e", `${flags.base}:${path}`], cwd);
          return true;
        } catch {
          return false;
        }
      },
      pageFiles: lines([
        "ls-tree",
        "-r",
        "--name-only",
        flags.base,
        "src/app/",
      ]).filter((path) => /\/page\.[a-z]+$/.test(path)),
    });
    for (const line of result.errors)
      error(
        `::error::${line} Fetch the base ref; a check that compares nothing proves nothing.`,
      );
    for (const line of result.raised)
      error(
        `::error::${line}. A ratchet baseline only goes down: split the file, drop the cast, take the page back down, instead of raising its number.`,
      );
    if (result.errors.length > 0) return 1;
    if (result.compared === 0) {
      error(
        "::error::No baseline entry was compared. Fetch the base ref; a check that compares nothing proves nothing.",
      );
      return 1;
    }
    if (result.raised.length > 0) return 1;
    log(`Ratchet baselines: ${result.compared} entries compared, none raised.`);
    return 0;
  }

  error(
    "Usage: release-policy.mjs <check|next|pr|migrations|deletions|attribution|released|baselines> ...",
  );
  return 2;
}

// Node loads the entry by its real path, so the path it was started with is
// resolved too: started through a symlinked folder (macOS's temp folder is
// one), the comparison would otherwise fail and every check would exit 0
// without running.
function startedDirectly() {
  try {
    return (
      import.meta.url ===
      pathToFileURL(realpathSync(process.argv[1] ?? "")).href
    );
  } catch {
    return false;
  }
}

if (startedDirectly()) {
  process.exitCode = main(process.argv.slice(2));
}
