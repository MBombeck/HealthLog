/**
 * Readings written through an access token are settled in sets like any other
 * batch. Held here, against Postgres:
 *
 *   - every row keeps the id of the token that wrote it;
 *   - the set gives the verdicts and leaves the rows that writing the same
 *     entries one by one does, whoever held the rows before: this token,
 *     another live one, a revoked, expired or silent one, or none;
 *   - a row another live token holds is not replaced;
 *   - a row the database refuses, or a lock in the middle, costs no other
 *     entry, and what was not stored is answered `failed`.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { POST as postBatch } from "@/app/api/measurements/batch/route";
import type { User } from "@/generated/prisma/client";
import {
  reconcileExternalMeasurement,
  reconcileExternalMeasurements,
} from "@/lib/measurements/reconcile-external-measurement";
import { reconcileExternalMeasurementsInChunks } from "@/lib/measurements/reconcile-in-chunks";
import type {
  ExternalMeasurementWrite,
  MeasurementReconciliationVerdict,
} from "@/lib/measurements/reconcile-contract";
import { MEASUREMENTS_WRITE_SCOPE } from "@/lib/measurements/scopes";

import { callRoute } from "../kit/call-route";
import { makeMeasurement, makeToken, makeUser } from "../kit/factories";
import { countStatements } from "./query-counter";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const at = (minute: number) =>
  new Date(Date.parse("2026-07-21T06:00:00.000Z") + minute * 60_000);
const LONG_AGO = at(-600);

const HOLDERS = [
  "mine",
  "live",
  "namesake",
  "revoked",
  "expired",
  "silent",
  "none",
] as const;
type Holder = (typeof HOLDERS)[number];

/** The state each holder's rows are met in, one minute each. */
const CASES = [
  "same",
  "changed",
  "moved",
  "other-id",
  "corrected",
  "person-deleted",
  "retired",
  "two-rows",
] as const;

const minuteOf = (holder: Holder, name: (typeof CASES)[number]) =>
  HOLDERS.indexOf(holder) * 100 + CASES.indexOf(name) * 5;

interface Account {
  user: User;
  tokens: Record<Exclude<Holder, "none">, string>;
  auth: Awaited<ReturnType<typeof makeToken>>;
}

async function account(): Promise<Account> {
  const user = await makeUser({ timezone: "UTC" });
  const mint = (name: string) =>
    makeToken(user, { permissions: [MEASUREMENTS_WRITE_SCOPE], name });
  const auth = await mint("Scale");
  const tokens = {
    mine: auth.tokenId,
    live: (await mint("Another bridge")).tokenId,
    namesake: (await mint("Scale")).tokenId,
    revoked: (await mint("Revoked")).tokenId,
    expired: (await mint("Expired")).tokenId,
    silent: (await mint("Silent")).tokenId,
  };
  const set = (id: string, data: object) =>
    prisma.apiToken.update({ where: { id }, data });
  await set(tokens.live, { lastUsedAt: new Date() });
  await set(tokens.namesake, { lastUsedAt: new Date() });
  await set(tokens.revoked, { revoked: true });
  await set(tokens.expired, { expiresAt: new Date(Date.now() - 60_000) });
  await set(tokens.silent, {
    lastUsedAt: new Date(Date.now() - 8 * 86_400_000),
  });
  return { user, tokens, auth };
}

/** Every holder's row in every state. */
async function seed({ user, tokens }: Account) {
  for (const holder of HOLDERS) {
    const row = (externalId: string, minute: number, extra = {}) =>
      makeMeasurement(user, {
        source: "EXTERNAL",
        value: 80,
        measuredAt: at(minute),
        externalId,
        ingestTokenId: holder === "none" ? null : tokens[holder],
        ...extra,
      });
    const id = (name: (typeof CASES)[number]) => `${holder}:${name}`;
    const minute = (name: (typeof CASES)[number]) => minuteOf(holder, name);
    await row(id("same"), minute("same"));
    await row(id("changed"), minute("changed"));
    await row(id("moved"), minute("moved") + 1);
    await row(`${id("other-id")}:before`, minute("other-id"));
    await row(id("corrected"), minute("corrected"), {
      recordingMethod: "MANUAL",
    });
    await row(id("person-deleted"), minute("person-deleted"), {
      deletedAt: LONG_AGO,
      deletedByPersonAt: LONG_AGO,
    });
    await row(id("retired"), minute("retired"), { deletedAt: LONG_AGO });
    await row(id("two-rows"), minute("two-rows"));
    await row(`${id("two-rows")}:beside`, minute("two-rows") + 1);
  }
}

/** One mixed batch: new entries, every seeded row, twins, a refused value. */
function batch({ user, tokens }: Account): ExternalMeasurementWrite[] {
  const entry = (
    externalId: string,
    minute: number,
    value = 81,
  ): ExternalMeasurementWrite => ({
    userId: user.id,
    type: "WEIGHT",
    value,
    unit: "kg",
    source: "EXTERNAL",
    measuredAt: at(minute),
    externalId,
    ingestTokenId: tokens.mine,
  });
  return [
    entry("new:1", 2_000),
    ...HOLDERS.flatMap((holder) =>
      CASES.map((name) =>
        entry(
          `${holder}:${name}`,
          minuteOf(holder, name) + (name === "two-rows" ? 1 : 0),
          name === "same" ? 80 : 81,
        ),
      ),
    ),
    entry("new:refused", 2_001, 5_000),
    entry("new:twice", 2_002),
    entry("new:twice", 2_003, 82),
    entry("new:shared-time", 2_004),
    entry("new:shared-time-too", 2_004, 82),
    entry("new:2", 2_005),
  ];
}

const shape = (verdict: MeasurementReconciliationVerdict) =>
  "row" in verdict
    ? {
        status: verdict.status,
        externalId: verdict.row.externalId,
        measuredAt: verdict.row.measuredAt,
        unchanged: "unchanged" in verdict && verdict.unchanged === true,
        tombstoned: "tombstoned" in verdict && verdict.tombstoned === true,
        retired: verdict.retiredCollisionId !== undefined,
        dirty: (verdict.dirtyIdentities ?? []).map((d) => d.measuredAt),
      }
    : {
        status: verdict.status,
        kind: verdict.status === "failed" ? verdict.error.kind : undefined,
      };

/** The rows as they stand, the token by whose it is. */
async function stored({ user, tokens }: Account) {
  const holderOf = new Map(Object.entries(tokens).map(([k, id]) => [id, k]));
  const rows = await prisma.measurement.findMany({
    where: { userId: user.id },
  });
  return rows
    .map((r) => ({
      externalId: r.externalId!.replace(/^retired:[^:]+:/, "retired:"),
      holder: r.ingestTokenId === null ? "none" : holderOf.get(r.ingestTokenId),
      measuredAt: r.measuredAt.toISOString(),
      value: r.value,
      recordingMethod: r.recordingMethod,
      deleted: r.deletedAt !== null,
      byPerson: r.deletedByPersonAt !== null,
      syncVersion: r.syncVersion,
    }))
    .sort((a, b) =>
      `${a.externalId}|${a.measuredAt}`.localeCompare(
        `${b.externalId}|${b.measuredAt}`,
      ),
    );
}

const oneByOne = (
  entries: readonly ExternalMeasurementWrite[],
  exactExternalMatch: "update" | "duplicate",
) =>
  prisma.$transaction(
    async (tx) => {
      const out: MeasurementReconciliationVerdict[] = [];
      for (const entry of entries) {
        out.push(
          await reconcileExternalMeasurement(tx, entry, { exactExternalMatch }),
        );
      }
      return out;
    },
    { timeout: 30_000 },
  );

beforeEach(() => truncateAllTables(prisma));

describe.each(["update", "duplicate"] as const)(
  "a mixed batch from a token (exact match: %s)",
  (exactExternalMatch) => {
    it("ends as writing it one by one does", async () => {
      const [one, set] = [await account(), await account()];
      await seed(one);
      await seed(set);

      const single = await countStatements(() =>
        oneByOne(batch(one), exactExternalMatch),
      );
      const together = await countStatements(() =>
        prisma.$transaction(
          (tx) =>
            reconcileExternalMeasurements(tx, batch(set), {
              exactExternalMatch,
            }),
          { timeout: 30_000 },
        ),
      );

      expect(together.result.map(shape)).toEqual(single.result.map(shape));
      expect(await stored(set)).toEqual(await stored(one));
      expect(together.count).toBeLessThan(single.count);
    });

    it("leaves another live token's rows alone and signs its own", async () => {
      const mine = await account();
      await seed(mine);
      const of = async (holder: Holder) =>
        (await stored(mine)).filter((r) => r.externalId.startsWith(holder));
      const before = await of("live");
      await prisma.$transaction(
        (tx) =>
          reconcileExternalMeasurements(tx, batch(mine), {
            exactExternalMatch,
          }),
        { timeout: 30_000 },
      );
      const live = (rows: Awaited<ReturnType<typeof of>>) =>
        rows.filter((r) => !r.deleted && r.externalId !== "live:retired");
      expect(live(await of("live"))).toEqual(live(before));
      const now = await stored(mine);
      expect(
        now.filter((r) => r.externalId.startsWith("new:")).map((r) => r.holder),
      ).toEqual(["mine", "mine", "mine", "mine"]);
      // What the person deleted stays deleted, whoever wrote it.
      const deleted = now.filter((r) =>
        r.externalId.endsWith(":person-deleted"),
      );
      expect(deleted).toHaveLength(HOLDERS.length);
      expect(deleted.every((r) => r.deleted && r.byPerson)).toBe(true);
      if (exactExternalMatch === "update") {
        const changed = now.filter((r) => r.externalId.endsWith(":changed"));
        for (const { externalId, holder, value } of changed) {
          const foreign = /^(live|namesake):/.exec(externalId)?.[1];
          expect({ externalId, holder, value }).toEqual({
            externalId,
            holder: foreign ?? "mine",
            value: foreign ? 80 : 81,
          });
        }
      }
    });
  },
);

/** Make the database fail the row holding `value` with `sqlstate`. */
async function withFailingValue(
  value: number,
  sqlstate: string,
  during: () => Promise<void>,
) {
  await prisma.$executeRawUnsafe(`
    CREATE FUNCTION test_failing_value() RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      IF NEW.value = ${value} THEN
        RAISE EXCEPTION 'refused' USING ERRCODE = '${sqlstate}';
      END IF;
      RETURN NEW;
    END $fn$`);
  try {
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER test_failing_value BEFORE INSERT OR UPDATE ON measurements
         FOR EACH ROW EXECUTE FUNCTION test_failing_value()`,
    );
    await during();
  } finally {
    await prisma.$executeRawUnsafe(
      "DROP FUNCTION IF EXISTS test_failing_value() CASCADE",
    );
  }
}

describe("a fault in the middle of a token's batch", () => {
  const BAD = 99.5;
  const entries = ({ user, tokens }: Account): ExternalMeasurementWrite[] =>
    Array.from({ length: 12 }, (_, i) => ({
      userId: user.id,
      type: "WEIGHT",
      value: i === 6 ? BAD : 70 + i,
      unit: "kg",
      source: "EXTERNAL",
      measuredAt: at(i),
      externalId: `e:${i}`,
      ingestTokenId: tokens.mine,
    }));
  const inChunks = (mine: Account) =>
    reconcileExternalMeasurementsInChunks(
      prisma,
      entries(mine),
      { exactExternalMatch: "update" },
      { onChunkFailure: "per-entry", chunk: 4 },
    );
  const ids = async (mine: Account) =>
    (await stored(mine)).map((r) => `${r.externalId} ${r.holder}`).sort();
  const all = (mine: Account, but: number[] = []) =>
    entries(mine)
      .flatMap((e, i) => (but.includes(i) ? [] : [`${e.externalId} mine`]))
      .sort();

  it("a row the database refuses costs only itself", async () => {
    const [one, set] = [await account(), await account()];
    await withFailingValue(BAD, "23514", async () => {
      const single = await oneByOne(entries(one), "update");
      const together = await inChunks(set);
      expect(together.map(shape)).toEqual(single.map(shape));
      expect(together.map((v) => v.status)).toEqual(
        entries(set).map((_, i) => (i === 6 ? "failed" : "inserted")),
      );
      expect(await stored(set)).toEqual(await stored(one));
      expect(await ids(set)).toEqual(all(set, [6]));
    });
  });

  it("a lock ends the batch there, and the repeat stores the rest once", async () => {
    const mine = await account();
    await withFailingValue(BAD, "40P01", async () => {
      const verdicts = await inChunks(mine);
      // The chunk that met the lock and all after it, as before.
      expect(verdicts.map((v) => v.status)).toEqual(
        entries(mine).map((_, i) => (i < 4 ? "inserted" : "failed")),
      );
      expect(await ids(mine)).toEqual(
        all(mine).filter((id) => /:[0-3] /.test(id)),
      );
    });
    const again = await inChunks(mine);
    expect(again.map((v) => v.status)).toEqual(
      entries(mine).map((_, i) => (i < 4 ? "duplicate" : "inserted")),
    );
    expect(await ids(mine)).toEqual(all(mine));
  });
});

it("answers a readings token's batch entry by entry as before", async () => {
  const mine = await account();
  const row = (externalId: string, minute: number, extra: object) =>
    makeMeasurement(mine.user, {
      source: "EXTERNAL",
      value: 80,
      measuredAt: at(minute),
      externalId,
      ...extra,
    });
  const own = { ingestTokenId: mine.tokens.mine };
  await row("own", 0, own);
  await row("live", 1, { ingestTokenId: mine.tokens.live });
  await row("revoked", 2, { ingestTokenId: mine.tokens.revoked });
  await row("none", 3, {});
  await row("deleted", 4, {
    ...own,
    deletedAt: LONG_AGO,
    deletedByPersonAt: LONG_AGO,
  });
  await row("corrected", 5, { ...own, recordingMethod: "MANUAL" });
  const names = [
    "new-1",
    "own",
    "live",
    "revoked",
    "none",
    "deleted",
    "corrected",
    "new-2",
  ];
  const send = async () => {
    const res = await callRoute(postBatch, {
      method: "POST",
      route: "/api/measurements/batch",
      auth: mine.auth,
      body: {
        entries: names.map((externalId, i) => {
          const minute = externalId.startsWith("new") ? 20 + i : i - 1;
          return {
            hkIdentifier: "HKQuantityTypeIdentifierBodyMass",
            value: 81,
            unit: "kg",
            startDate: at(minute).toISOString(),
            endDate: at(minute).toISOString(),
            externalId,
          };
        }),
      },
    });
    expect(res.status).toBeLessThan(300);
    return (res.data as { entries: Array<{ status: string }> }).entries.map(
      (e, i) => `${names[i]} ${e.status}`,
    );
  };
  // A sample is written once: a stored one is a duplicate, whoever wrote it,
  // and one the person deleted is left out.
  const answers = (fresh: string) =>
    names.map((n) => {
      if (n === "deleted") return `${n} skipped`;
      return `${n} ${n.startsWith("new") ? fresh : "duplicate"}`;
    });
  const before = await stored(mine);
  expect(await send()).toEqual(answers("inserted"));
  expect(await send()).toEqual(answers("duplicate"));
  const now = await stored(mine);
  const isNew = (r: { externalId: string }) => r.externalId.startsWith("new");
  expect(now.filter((r) => !isNew(r))).toEqual(before);
  expect(now.filter(isNew).map((r) => r.holder)).toEqual(["mine", "mine"]);
});
