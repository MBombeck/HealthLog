/**
 * The statements that end every credential an account holds.
 *
 * A leaf module, so the account-deletion lock can run the same list inside
 * its own transaction without importing the session module (and with it
 * `next/headers`). `destroyAllSessions` runs it as a batch.
 */
import type { Prisma } from "@/generated/prisma/client";

type CredentialStore = Pick<
  Prisma.TransactionClient,
  | "session"
  | "apiToken"
  | "refreshToken"
  | "trustedDevice"
  | "mcpOAuthConnection"
  | "clinicianShareLink"
  | "cycleCalendarFeed"
  | "careCalendarFeed"
  | "emergencyCardLink"
  | "walletPass"
  | "stepUpElevation"
  | "pushSubscription"
>;

/**
 * The statements that end every credential `userId` holds, unexecuted, so
 * the same list runs as `destroyAllSessions`' batch and inside a caller's own
 * transaction (account deletion locks the account with them). Each is a lazy
 * Prisma promise: nothing runs until it is awaited or batched.
 */
export function credentialRevocations(
  db: CredentialStore,
  userId: string,
): Prisma.PrismaPromise<unknown>[] {
  const now = new Date();
  return [
    // Stays first: `destroyAllSessions` reads the web-session count from it.
    db.session.deleteMany({ where: { userId } }),
    db.apiToken.updateMany({
      where: { userId, revoked: false },
      data: { revoked: true },
    }),
    db.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    }),
    // A credential rotation also kills every "remember this device"
    // trusted-device token: a stolen device cookie must not survive a
    // password change or account-credential remediation.
    db.trustedDevice.deleteMany({ where: { userId } }),
    // A connected AI assistant holds a refresh chain of its own: revoking its
    // access tokens above left the connection able to mint the next one.
    db.mcpOAuthConnection.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now },
    }),
    // A clinician share link opens the record without signing in. Whoever
    // held the old password could have made one, and it would outlive the
    // change; the owner makes a fresh link for the people who should keep it.
    // The links this account minted for a profile it manages end with it.
    db.clinicianShareLink.updateMany({
      where: { OR: [{ userId }, { createdById: userId }], revokedAt: null },
      data: { revokedAt: now },
    }),
    // A cycle calendar feed is the same kind of door (#1350): a URL that
    // serves the record's forecast to whoever holds it. Both the feeds on this
    // record and the ones this account minted on a record it manages end here,
    // so a remediation never leaves a link it cannot see.
    db.cycleCalendarFeed.updateMany({
      where: { OR: [{ userId }, { createdById: userId }], revokedAt: null },
      data: { revokedAt: now },
    }),
    // The care calendar feed is the same kind of door for visits and dates
    // coming due: the feeds on this record and the ones this account minted
    // as the guardian of a managed profile.
    db.careCalendarFeed.updateMany({
      where: { OR: [{ userId }, { createdById: userId }], revokedAt: null },
      data: { revokedAt: now },
    }),
    // An Apple Wallet pass carries such a link too (v1.50). The pass is
    // stamped with the reason here and its link ends in the statement below;
    // the void-push cron tells the devices that hold it.
    db.walletPass.updateMany({
      where: { OR: [{ userId }, { createdById: userId }], voidedAt: null },
      data: { voidedAt: now, voidReason: "CREDENTIAL_RESET" },
    }),
    // The emergency card's QR link opens the card without signing in. A
    // printed card goes dark with it; the owner prints a fresh one.
    db.emergencyCardLink.updateMany({
      where: { OR: [{ userId }, { createdById: userId }], revokedAt: null },
      data: { revokedAt: now },
    }),
    db.stepUpElevation.deleteMany({ where: { userId } }),
    // A browser that is signed out takes no more reminders, like a phone
    // (`signed-out-push.ts`). A subscription names no session, so all of them
    // go; the browser that stays signed in stores its own again
    // (`restoreWebPush`).
    db.pushSubscription.deleteMany({ where: { userId } }),
  ];
}
