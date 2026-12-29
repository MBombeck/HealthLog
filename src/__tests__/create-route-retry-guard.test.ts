/**
 * A create a client may have to send again says how the repeat is handled.
 *
 * When only the answer to a POST is lost, the client sends it again. A route
 * that ignores `Idempotency-Key` and has no natural key then writes a second
 * row: that is how seizure types, mood tags, tag groups, Coach reminders and
 * travel entries came to be stored twice.
 *
 * So a `route.ts` that inserts a row itself wraps its POST in
 * `withIdempotency`, or is listed below with what stops the second row.
 *
 * Limit: only inserts written in the route file are seen. A route that hands
 * the insert to a service module is not, so this is a floor and not a proof.
 */
import { describe, expect, it } from "vitest";

import { SERVER_FEATURES, SERVER_FEATURE_DOCS } from "@/lib/server-features";

import { readSourceText, walkSourceFiles } from "./helpers/source-files";

const INSERT = /\.(?:create|createMany|createManyAndReturn)\(/;
const EXPORTS_POST = /export\s+(?:const|async\s+function)\s+POST\b/;
const WRAPPED_POST =
  /export\s+const\s+POST\s*=\s*(?:apiHandler\(\s*)?withIdempotency\s*[(<]/;

/** Why a repeat of the unwrapped POST does not leave a second usable row. */
const HANDLED_OTHERWISE: Readonly<Record<string, string>> = {
  // The row has a natural key; the repeat finds it or is refused.
  "admin/backups/upload": "The account's username is unique (409).",
  "admin/notifications/test": "One channel per account and type.",
  "auth/me/mfa/webauthn/register/verify": "The credential id is unique.",
  "auth/passkey/register-verify": "The credential id is unique.",
  "auth/register": "The username is unique, and there is no caller to key on.",
  "coach/reminder-suggestions": "One Coach reminder per metric (200).",
  devices: "Upserts by device identity.",
  "insights/chat/messages/[id]/feedback": "One rating per message (409).",
  "medications/[id]/schedule-revisions": "Overlapping eras are refused (422).",
  "notifications/web-push": "Upserts by endpoint; one channel per type.",
  "vaccinations/custom": "The name is unique per record (409).",
  // The answer carries a secret, which the replay store refuses to keep.
  "care/feed-subscription": "One live link per record (409).",
  "cycle/feed-subscription": "One live link per record (409).",
  "cycle/feed-subscription/rotate": "A repeat revokes the link before it.",
  "emergency-card/link": "One live link per record (409).",
  "health-connect/pair": "The pairing code is spent once.",
  "health-connect/pairing": "The code is short-lived and single-use.",
  // Known gap: a repeat leaves a second live invite.
  "admin/invites": "Open: the invite of the lost answer stays valid.",
};

const root = "src/app/api";

const inserting = walkSourceFiles(root, { floor: 300 })
  .filter((file) => file === "route.ts" || file.endsWith("/route.ts"))
  .map((file) => ({
    route: file.replace(/\/?route\.ts$/, ""),
    source: readSourceText(`${root}/${file}`),
  }))
  .filter(({ source }) => EXPORTS_POST.test(source) && INSERT.test(source));

const unprotected = inserting
  .filter(({ source }) => !WRAPPED_POST.test(source))
  .map(({ route }) => route)
  .sort();

describe("a POST that inserts a row handles its own repeat", () => {
  it("sees the inserting routes at all", () => {
    expect(inserting.length).toBeGreaterThan(30);
  });

  it("wraps every inserting POST or names what stops the second row", () => {
    expect(
      unprotected.filter((route) => !(route in HANDLED_OTHERWISE)),
      "These routes insert a row and ignore Idempotency-Key. Wrap the POST in " +
        "withIdempotency, or list the route with what stops a second row.",
    ).toEqual([]);
  });

  it("keeps no entry for a route that no longer needs one", () => {
    expect(
      Object.keys(HANDLED_OTHERWISE)
        .filter((route) => !unprotected.includes(route))
        .sort(),
    ).toEqual([]);
  });
});

/**
 * The iPhone app retries these creates only when `mutations.create-retry` is
 * in `features`, and it asks for nothing else. A route that stopped reading
 * the key while the feature is still published would be written twice again.
 */
describe("mutations.create-retry keeps its promise", () => {
  const REPLAYS = [
    "coach/reminders",
    "coach/suggested-actions",
    "environment/travel",
    "managed-profiles",
    "measurement-reminders/{id}/complete",
    "measurement-reminders/{id}/satisfy",
    "measurement-reminders/{id}/skip",
    "mood/tags/custom",
    "mood/tags/groups",
    "seizures/types",
  ];
  /** The answer holds a secret: the repeat is refused, not replayed. */
  const REFUSES = ["mcp/tokens", "share-links"];

  const source = (route: string) =>
    readSourceText(`${root}/${route.replace("{id}", "[id]")}/route.ts`);

  it("is published and names exactly these routes", () => {
    expect(SERVER_FEATURES).toContain("mutations.create-retry");
    const named = [
      ...SERVER_FEATURE_DOCS["mutations.create-retry"].matchAll(
        /POST \/api\/([a-z/{}-]+)/g,
      ),
    ].map((match) => match[1]);
    expect(named.sort()).toEqual([...REPLAYS, ...REFUSES].sort());
  });

  it.each([...REPLAYS, ...REFUSES])("POST /api/%s reads the key", (route) => {
    expect(source(route)).toMatch(WRAPPED_POST);
  });

  it.each(REFUSES)("POST /api/%s creates once per key", (route) => {
    expect(source(route)).toMatch(/\bcreateOncePerKey\(/);
  });
});
