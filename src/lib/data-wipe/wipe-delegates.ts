/**
 * Resolving a wipe model name to the Prisma delegate that deletes its rows,
 * for one account or for all of them. The plan of which models a wipe covers
 * lives in `wipe-plan.ts`; this file only turns a name into a delete.
 */
import {
  eraseAccountAuditLog,
  eraseWholeAuditLog,
} from "@/lib/account-deletion/audit-erasure";
import type { Prisma } from "@/generated/prisma/client";
import {
  WIPE_CATALOGUE_MODELS,
  WIPE_KEPT_ROWS,
  WIPE_OWNER_FIELDS,
  wipeDelegateKey,
  wipeWhere,
} from "./wipe-plan";
import { stripClaimedHandovers } from "./claimed-handovers";

/**
 * What a per-account wipe takes out of the rows {@link WIPE_KEPT_ROWS} leaves
 * in place, for the models whose kept rows name somebody.
 */
const WIPE_STRIPPERS: Readonly<
  Record<string, (client: object, userId: string) => Promise<void>>
> = {
  ManagedProfileHandover: stripClaimedHandovers,
};

/** The narrow slice of a Prisma delegate the wipe loop uses. */
export interface UserScopedDeleteDelegate {
  deleteMany(args: { where: { userId: string } }): Promise<{ count: number }>;
}

/** The same slice for the admin wipe, which selects no account at all. */
export interface UnscopedDeleteDelegate {
  deleteMany(args: Record<string, never>): Promise<{ count: number }>;
}

interface RawDeleteDelegate {
  deleteMany(args: { where?: object }): Promise<{ count: number }>;
}

/**
 * Wiped models whose rows the app's own database role may not delete
 * (`APPEND_ONLY_TABLES` in `scripts/db-app-role.mjs`), and what erases them
 * instead. A plain `deleteMany` on one of these fails on a standard install
 * and takes the whole wipe down with it, while it passes wherever the app
 * runs as the database owner. `wipe-restricted-tables-guard.test.ts` holds
 * this map against the script's lists.
 */
export const WIPE_ERASERS: Readonly<
  Record<
    string,
    {
      account(tx: Prisma.TransactionClient, userId: string): Promise<number>;
      all(tx: Prisma.TransactionClient): Promise<number>;
    }
  >
> = {
  AuditLog: { account: eraseAccountAuditLog, all: eraseWholeAuditLog },
};

/**
 * The Prisma delegate for a model name, or a thrown error naming the model.
 *
 * One documented cast: {@link WIPE_MODELS} is a literal list of model names
 * checked against `schema.prisma` by the completeness test, and every entry
 * indexes a delegate that exposes `deleteMany`. The test also asserts every
 * entry resolves, so an unresolvable name fails the build rather than the
 * request.
 */
function rawDelegate(client: object, model: string): RawDeleteDelegate {
  const delegate = (client as Record<string, RawDeleteDelegate>)[
    wipeDelegateKey(model)
  ];
  if (!delegate || typeof delegate.deleteMany !== "function") {
    throw new Error(`No Prisma delegate for wipe model "${model}"`);
  }
  return delegate;
}

/**
 * Resolve a model name to its delegate on a client or transaction handle.
 *
 * A model listed in {@link WIPE_OWNER_FIELDS} gets a wrapper that rewrites the
 * caller's `{ userId }` into that model's own ownership predicate. The caller
 * still says "this account's rows" and still gets a count back; only the
 * translation moved, and it moved to the file that declares the columns rather
 * than to the loop that does not know about them.
 */
export function resolveWipeDelegate(
  client: object,
  model: string,
): UserScopedDeleteDelegate {
  const eraser = WIPE_ERASERS[model];
  if (eraser) {
    const tx = client as Prisma.TransactionClient;
    return {
      deleteMany: async ({ where }) => ({
        count: await eraser.account(tx, where.userId),
      }),
    };
  }
  const delegate = rawDelegate(client, model);
  if (!WIPE_OWNER_FIELDS[model] && !WIPE_KEPT_ROWS[model]) {
    return delegate as UserScopedDeleteDelegate;
  }
  return {
    deleteMany: async ({ where }) => {
      await WIPE_STRIPPERS[model]?.(client, where.userId);
      return delegate.deleteMany({ where: wipeWhere(model, where.userId) });
    },
  };
}

/**
 * Resolve a model name to a delegate that deletes every account's rows of it.
 *
 * The admin wipe asks a different question from the per-account one — "every
 * account's rows" rather than "this account's rows" — so it gets its own
 * resolver instead of a `where` the caller has to remember to leave out.
 * {@link WIPE_OWNER_FIELDS} is irrelevant here by construction: with no
 * account to select, a row that belongs to two of them is deleted once. A
 * model in {@link WIPE_CATALOGUE_MODELS} keeps the rows that belong to nobody.
 */
export function resolveGlobalWipeDelegate(
  client: object,
  model: string,
): UnscopedDeleteDelegate {
  const eraser = WIPE_ERASERS[model];
  if (eraser) {
    const tx = client as Prisma.TransactionClient;
    return { deleteMany: async () => ({ count: await eraser.all(tx) }) };
  }
  const delegate = rawDelegate(client, model);
  const where = WIPE_CATALOGUE_MODELS.includes(model)
    ? { userId: { not: null } }
    : {};
  return { deleteMany: () => delegate.deleteMany({ where }) };
}
