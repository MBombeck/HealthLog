/**
 * v1.23 — security-activity feed. The SHARED read both the account-security
 * surface and the data-sovereignty privacy dashboard consume: a user-scoped,
 * read-only window onto the `AuditLog` rows that matter for account security —
 * logins, MFA events, password changes, token/session revocations, exports,
 * and deletions. No new storage: it reuses the existing
 * `@@index([userId, action, createdAt(sort: Desc)])`.
 */

/**
 * The audit actions of the user-facing security-activity feed, for one user:
 * every `auth.*` event, every export action (`export.download`,
 * `health-record.export`, `user.export.*`) and the two erasure actions.
 */
export function securityActivityWhere(userId: string) {
  return {
    userId,
    OR: [
      { action: { startsWith: "auth." } },
      { action: { contains: "export" } },
      { action: { in: ["user.account.delete", "user.data.clear"] } },
    ],
  };
}
