/**
 * The operator reset CLI ends exactly what the app's credential rule ends.
 *
 * `credentialRevocations` is the one list of statements behind every in-app
 * "end every way into this account" path. The operator reset CLI cannot import
 * it (plain `node`, no Prisma client in the image), so it runs the table form
 * of the same list, `credential-revocation-statements.mjs`. The CLI used to
 * spell its own five statements and left connected assistants, share links,
 * calendar feeds, emergency-card links and Wallet passes alive after a reset
 * whose runbook says it revokes every access path.
 *
 * This guard runs `credentialRevocations` against a recorder, maps each call
 * to its table and columns through `prisma/schema.prisma`, and holds the
 * table list equal to it in order. It also holds the CLI to running that
 * list and nothing of its own.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { credentialRevocations } from "@/lib/auth/credential-revocations";
import {
  CREDENTIAL_REVOCATION_STATEMENTS,
  NOW,
  credentialRevocationQueries,
} from "@/lib/auth/credential-revocation-statements.mjs";

import { stripComments } from "./helpers/source-files";

const ROOT = process.cwd();
const USER = "user-under-reset";

type Recorded = {
  model: string;
  method: string;
  args: Record<string, unknown>;
};

function recordRevocations(): Recorded[] {
  const calls: Recorded[] = [];
  const db = new Proxy(
    {},
    {
      get: (_t, model: string) =>
        new Proxy(
          {},
          {
            get: (_m, method: string) => (args: Record<string, unknown>) => {
              calls.push({ model, method, args });
              return Promise.resolve({ count: 0 });
            },
          },
        ),
    },
  );
  credentialRevocations(db as never, USER);
  return calls;
}

/** `model` key (camelCase delegate) to its table and field-to-column map. */
function schemaNames(): Map<
  string,
  { table: string; columns: Map<string, string> }
> {
  const schema = readFileSync(join(ROOT, "prisma/schema.prisma"), "utf8");
  const out = new Map<
    string,
    { table: string; columns: Map<string, string> }
  >();
  for (const block of schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)) {
    const [, name, body] = block;
    const table = body.match(/@@map\("([^"]+)"\)/)?.[1] ?? name;
    const columns = new Map<string, string>();
    for (const line of body.split("\n")) {
      const field = line.match(/^\s+(\w+)\s+\w+/);
      if (!field) continue;
      columns.set(field[1], line.match(/@map\("([^"]+)"\)/)?.[1] ?? field[1]);
    }
    out.set(name[0].toLowerCase() + name.slice(1), { table, columns });
  }
  return out;
}

/** One recorded Prisma call, in the table terms the `.mjs` list uses. */
function asStatement(call: Recorded) {
  const names = schemaNames().get(call.model);
  if (!names) throw new Error(`no model ${call.model} in the schema`);
  const column = (field: string) => {
    const c = names.columns.get(field);
    if (!c) throw new Error(`no field ${call.model}.${field} in the schema`);
    return c;
  };
  const { OR, ...rest } = call.args.where as Record<string, unknown>;
  const ownerFields: string[] = OR
    ? (OR as Record<string, unknown>[]).map((clause) => {
        const [[field, value]] = Object.entries(clause);
        expect(value).toBe(USER);
        return field;
      })
    : [];
  const live: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(rest)) {
    if (value === USER) ownerFields.push(field);
    else live[column(field)] = value;
  }
  const statement: Record<string, unknown> = {
    table: names.table,
    owners: ownerFields.map(column),
  };
  if (call.method === "updateMany") {
    statement.live = live;
    statement.set = Object.fromEntries(
      Object.entries(call.args.data as Record<string, unknown>).map(
        ([field, value]) => [
          column(field),
          value instanceof Date ? NOW : value,
        ],
      ),
    );
  } else {
    expect(call.method).toBe("deleteMany");
    expect(live).toEqual({});
  }
  return statement;
}

describe("the operator reset ends every credential the app's rule ends", () => {
  it("lists the same statements as credentialRevocations, in order", () => {
    const recorded = recordRevocations();
    expect(recorded.length).toBeGreaterThanOrEqual(11);
    expect(CREDENTIAL_REVOCATION_STATEMENTS.map((s) => ({ ...s }))).toEqual(
      recorded.map(asStatement),
    );
  });

  it("builds parameterised SQL with the owner as $1", () => {
    const queries = credentialRevocationQueries(USER);
    expect(queries).toHaveLength(CREDENTIAL_REVOCATION_STATEMENTS.length);
    for (const q of queries) expect(q.values[0]).toBe(USER);
    expect(queries.find((q) => q.table === "sessions")).toEqual({
      table: "sessions",
      text: 'DELETE FROM "sessions" WHERE "user_id" = $1',
      values: [USER],
    });
    expect(queries.find((q) => q.table === "wallet_passes")).toEqual({
      table: "wallet_passes",
      text:
        'UPDATE "wallet_passes" SET "voided_at" = now(), "void_reason" = $2 ' +
        'WHERE ("user_id" = $1 OR "created_by_id" = $1) AND "voided_at" IS NULL',
      values: [USER, "CREDENTIAL_RESET"],
    });
    expect(queries.find((q) => q.table === "api_tokens")).toEqual({
      table: "api_tokens",
      text: 'UPDATE "api_tokens" SET "revoked" = $3 WHERE "user_id" = $1 AND "revoked" = $2',
      values: [USER, false, true],
    });
  });

  it("the CLI runs that list and writes no credential statement of its own", () => {
    const cli = stripComments(
      readFileSync(join(ROOT, "scripts/reset-password.mjs"), "utf8"),
    );
    expect(cli).toMatch(
      /from\s+"\.\.\/src\/lib\/auth\/credential-revocation-statements\.mjs"/,
    );
    expect(cli).toMatch(/\bcredentialRevocationQueries\s*\(/);
    const writes = [...cli.matchAll(/\b(?:UPDATE|DELETE\s+FROM)\s+"?(\w+)/gi)]
      .map((m) => m[1])
      .filter((t) => t !== "users");
    expect(writes).toEqual([]);
  });
});
