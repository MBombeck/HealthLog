/**
 * Every credential an account holds, as the table statements that end it.
 *
 * `credentialRevocations` (credential-revocations.ts) is the rule the app
 * runs: the password change, the admin reset, the admin force logout and the
 * account-deletion lock. The operator reset CLI (scripts/reset-password.mjs)
 * runs under plain `node` in the production image, where neither `tsx` nor the
 * Prisma client can be imported, so it cannot call that function. This plain
 * `.mjs` module is the same list in table terms, and the CLI runs exactly
 * these statements. `src/__tests__/credential-revocation-parity.test.ts` runs
 * `credentialRevocations` against a recorder, maps every call through the
 * `@map`/`@@map` names in `prisma/schema.prisma` and holds this list equal to
 * it, entry for entry and in order. A door added to one list and not the other
 * fails there.
 *
 * Each entry names its table, the owner columns (one of them must equal the
 * account), the columns a live row still has (`live`) and, for a revocation
 * rather than a delete, the columns it sets (`set`). `NOW` stands for the
 * moment of the reset.
 */

/** The moment of the reset, in a `set` entry. */
export const NOW = Object.freeze({ now: true });

/**
 * @typedef {{
 *   table: string;
 *   owners: readonly string[];
 *   live?: Readonly<Record<string, string | boolean | null>>;
 *   set?: Readonly<Record<string, string | boolean | typeof NOW>>;
 * }} CredentialRevocationStatement
 */

/** @type {readonly CredentialRevocationStatement[]} */
export const CREDENTIAL_REVOCATION_STATEMENTS = Object.freeze([
  { table: "sessions", owners: ["user_id"] },
  {
    table: "api_tokens",
    owners: ["user_id"],
    live: { revoked: false },
    set: { revoked: true },
  },
  {
    table: "refresh_tokens",
    owners: ["user_id"],
    live: { revoked_at: null },
    set: { revoked_at: NOW },
  },
  { table: "trusted_devices", owners: ["user_id"] },
  {
    table: "mcp_oauth_connections",
    owners: ["user_id"],
    live: { revoked_at: null },
    set: { revoked_at: NOW },
  },
  {
    table: "clinician_share_links",
    owners: ["user_id", "created_by_id"],
    live: { revoked_at: null },
    set: { revoked_at: NOW },
  },
  {
    table: "cycle_calendar_feeds",
    owners: ["user_id", "created_by_id"],
    live: { revoked_at: null },
    set: { revoked_at: NOW },
  },
  {
    table: "care_calendar_feeds",
    owners: ["user_id", "created_by_id"],
    live: { revoked_at: null },
    set: { revoked_at: NOW },
  },
  {
    table: "wallet_passes",
    owners: ["user_id", "created_by_id"],
    live: { voided_at: null },
    set: { voided_at: NOW, void_reason: "CREDENTIAL_RESET" },
  },
  {
    table: "emergency_card_links",
    owners: ["user_id", "created_by_id"],
    live: { revoked_at: null },
    set: { revoked_at: NOW },
  },
  { table: "step_up_elevations", owners: ["user_id"] },
  { table: "push_subscriptions", owners: ["user_id"] },
]);

/**
 * The statements as parameterised SQL for `userId` (`$1`). Identifiers come
 * from the fixed list above, never from input; every value is a parameter.
 * The caller runs them inside its own transaction, with the session time zone
 * set to UTC so `now()` lands in the `timestamp` columns the way the app
 * writes them.
 *
 * @param {string} userId
 * @returns {{ table: string; text: string; values: unknown[] }[]}
 */
export function credentialRevocationQueries(userId) {
  return CREDENTIAL_REVOCATION_STATEMENTS.map((statement) => {
    const values = [userId];
    const param = (value) => {
      values.push(value);
      return `$${values.length}`;
    };
    const owners = statement.owners.map((column) => `"${column}" = $1`);
    const where = [
      owners.length > 1 ? `(${owners.join(" OR ")})` : owners[0],
      ...Object.entries(statement.live ?? {}).map(([column, value]) =>
        value === null
          ? `"${column}" IS NULL`
          : `"${column}" = ${param(value)}`,
      ),
    ].join(" AND ");
    const text = statement.set
      ? `UPDATE "${statement.table}" SET ${Object.entries(statement.set)
          .map(
            ([column, value]) =>
              `"${column}" = ${value === NOW ? "now()" : param(value)}`,
          )
          .join(", ")} WHERE ${where}`
      : `DELETE FROM "${statement.table}" WHERE ${where}`;
    return { table: statement.table, text, values };
  });
}
