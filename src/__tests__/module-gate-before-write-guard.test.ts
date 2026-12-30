/**
 * A refused request writes nothing: in every route handler that checks a
 * module gate, no write comes before the first gate.
 *
 * The cycle gate once created a profile row before it refused, so an account
 * with cycle off gained a row from asking. That was fixed inside the gate;
 * this holds every handler to the same order. Before its first gate call a
 * handler may authenticate, rate-limit and read, but not call a mutating
 * Prisma method, raw SQL or a `getOrCreate*` helper.
 *
 * The other way round for removal: disconnecting deletes a stored key, so no
 * integration may ask for its module first. Whoever switched the area off must
 * still be able to take the key back.
 *
 * A text matcher: it sees writes spelled in the handler, not ones a helper
 * hides. The helpers that matter are named in `WRITE_BEFORE_GATE`.
 */
import { describe, expect, it } from "vitest";

import type { IntegrationKey } from "@/lib/integrations/status";

import { readSourceFolder, stripComments } from "./helpers/source-files";

const GATE_CALL = /\brequire(?:Module|Cycle|Illness|Seizures)Enabled\s*\(/;

const WRITE_BEFORE_GATE =
  /\.(?:create|createMany|createManyAndReturn|update|updateMany|upsert|delete|deleteMany)\s*\(|\$(?:executeRaw|executeRawUnsafe)\b|\bgetOrCreate[A-Z]\w*\s*\(/;

const HANDLER_START =
  /export\s+(?:const\s+(?:GET|POST|PUT|PATCH|DELETE)\s*=|async\s+function\s+(?:GET|POST|PUT|PATCH|DELETE)\b)/g;

/** Each exported handler's text, up to the next handler or the file's end. */
function handlers(code: string): Array<{ name: string; body: string }> {
  const starts = [...code.matchAll(HANDLER_START)].map((m) => ({
    at: m.index,
    name: m[0].replace(/\W+/g, " ").trim().split(" ").pop() ?? "?",
  }));
  return starts.map((s, i) => ({
    name: s.name,
    body: code.slice(s.at, starts[i + 1]?.at ?? code.length),
  }));
}

const isRoute = (rel: string) =>
  rel.endsWith("route.ts") && !rel.includes("__tests__/");

describe("module gates come before writes", () => {
  const gated = readSourceFolder("src/app", { floor: 500, include: isRoute })
    .flatMap(([rel, text]) =>
      handlers(stripComments(text)).map((h) => ({ rel, ...h })),
    )
    .filter((h) => GATE_CALL.test(h.body));

  it("the matchers find writes and gates", () => {
    expect(WRITE_BEFORE_GATE.test("await prisma.cycleProfile.upsert({")).toBe(
      true,
    );
    expect(WRITE_BEFORE_GATE.test("await getOrCreateCycleProfile(id)")).toBe(
      true,
    );
    expect(WRITE_BEFORE_GATE.test("await tx.$executeRaw`UPDATE`")).toBe(true);
    expect(WRITE_BEFORE_GATE.test("await prisma.user.findUnique({")).toBe(
      false,
    );
    // An empty set would pass the check below without looking at anything.
    expect(gated.length).toBeGreaterThan(150);
  });

  it("no gated handler writes before its first gate", () => {
    const offenders = gated
      .filter((h) => {
        const before = h.body.slice(0, h.body.search(GATE_CALL));
        return WRITE_BEFORE_GATE.test(before);
      })
      .map((h) => `${h.rel} ${h.name}`);
    expect(offenders).toEqual([]);
  });
});

/** The route that disconnects each integration. A new one must name its own. */
const REMOVAL: Record<
  IntegrationKey | "document-sources" | "document-folders",
  `${"POST" | "DELETE"} ${string}`
> = {
  withings: "POST withings/disconnect",
  whoop: "POST whoop/disconnect",
  "google-health": "POST google-health/disconnect",
  polar: "POST polar/disconnect",
  oura: "POST oura/disconnect",
  strava: "POST strava/disconnect",
  garmin: "POST garmin/disconnect",
  nightscout: "POST nightscout/disconnect",
  dawarich: "POST dawarich/disconnect",
  sparkyfitness: "POST sparkyfitness/disconnect",
  "health-connect-remote": "DELETE import/health-connect-remote",
  "document-sources": "DELETE documents/sources/[system]",
  "document-folders": "DELETE documents/folders/[kind]",
};

/** A gate in the handler, or a shared admission that asks for the module. */
function asksForModule(body: string): boolean {
  return (
    GATE_CALL.test(body) ||
    (/\badmit\w*Caller\s*\(/.test(body) && !/needsModule:\s*false/.test(body))
  );
}

describe("disconnecting never asks for the module", () => {
  const all = new Map(
    readSourceFolder("src/app", { floor: 500, include: isRoute }).flatMap(
      ([rel, text]) =>
        handlers(stripComments(text)).map((h) => [
          `${h.name} ${rel.replace(/^.*?api\//, "").replace(/\/route\.ts$/, "")}`,
          h.body,
        ]),
    ),
  );

  it.each(Object.entries(REMOVAL))("%s", (_key, route) => {
    const body = all.get(route);
    expect(body, `${route} exists`).toBeDefined();
    expect(asksForModule(body!)).toBe(false);
  });

  it("holds for every route named disconnect", () => {
    const named = [...all].filter(([route]) => route.endsWith("/disconnect"));
    expect(named.length).toBeGreaterThan(9);
    expect(
      named.filter(([, body]) => asksForModule(body)).map(([route]) => route),
    ).toEqual([]);
  });
});
