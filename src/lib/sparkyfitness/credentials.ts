/**
 * Per-user SparkyFitness connection credentials.
 *
 * Stored encrypted on `User` (`sparkyfitnessUrlEncrypted` and
 * `sparkyfitnessApiKeyEncrypted`) via the fail-closed `*Encrypted` convention,
 * mirroring Nightscout and Dawarich. This helper is the single read+decrypt
 * path shared by sync, status, and test routes.
 */
import { decrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";

export interface SparkyFitnessCredentials {
  baseUrl: string;
  apiKey: string;
  lastFullSyncAt: Date | null;
  /** The stored ciphertext: another one means the person connected again. */
  storedUrl: string;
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

  return {
    baseUrl: decrypt(user.sparkyfitnessUrlEncrypted),
    apiKey: decrypt(user.sparkyfitnessApiKeyEncrypted),
    lastFullSyncAt: user.sparkyfitnessLastFullSyncAt,
    storedUrl: user.sparkyfitnessUrlEncrypted,
  };
}
