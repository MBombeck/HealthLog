/**
 * Per-user SparkyFitness connection credentials.
 *
 * Stored encrypted on `User` (`sparkyfitnessUrlEncrypted` and
 * `sparkyfitnessApiKeyEncrypted`) via the fail-closed `*Encrypted` convention,
 * mirroring Nightscout and Dawarich. This helper is the single read+decrypt
 * path shared by sync, status, and test routes.
 */
import { hashToken } from "@/lib/auth/hmac";
import { decrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";

export interface SparkyFitnessCredentials {
  baseUrl: string;
  apiKey: string;
  lastFullSyncAt: Date | null;
  /** The stored ciphertext: another one means the person connected again. */
  storedUrl: string;
  /**
   * Names the connection on every meal and water total it writes. Another
   * instance or another account's key gives another stamp, and a sync removes
   * only what carries its own. The same account under a new address or key
   * puts the new stamp on each meal it reads again, by the meal's id.
   */
  stamp: string;
}

/**
 * Fetch and decrypt the user's SparkyFitness connection. Returns null when
 * either the URL or the API key is missing.
 */
export async function getUserSparkyFitnessCredentials(
  userId: string,
): Promise<SparkyFitnessCredentials | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      sparkyfitnessUrlEncrypted: true,
      sparkyfitnessApiKeyEncrypted: true,
      sparkyfitnessLastFullSyncAt: true,
    },
  });

  if (!user?.sparkyfitnessUrlEncrypted || !user.sparkyfitnessApiKeyEncrypted) {
    return null;
  }

  const baseUrl = decrypt(user.sparkyfitnessUrlEncrypted);
  const apiKey = decrypt(user.sparkyfitnessApiKeyEncrypted);
  return {
    baseUrl,
    apiKey,
    lastFullSyncAt: user.sparkyfitnessLastFullSyncAt,
    storedUrl: user.sparkyfitnessUrlEncrypted,
    stamp: `sf:${hashToken(`${baseUrl}\n${apiKey}`).slice(0, 16)}`,
  };
}
