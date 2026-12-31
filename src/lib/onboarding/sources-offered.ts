/**
 * Whether the "sources" screen would show a row, asked when the answer to
 * "who" pins the plan: a screen with nothing to connect is not a step.
 *
 * Mirrors the rows of `sources-screen.tsx`: the file row once the first run is
 * behind the account, the iPhone row on an HTTPS address, and one row per
 * service this account or server holds an app for. A request without an
 * `Origin` is a native client, which lists its own sources.
 */
import { prisma } from "@/lib/db";
import { getOuraClientCredentials } from "@/lib/oura/credentials";
import { getPolarClientCredentials } from "@/lib/polar/credentials";
import { getStravaClientCredentials } from "@/lib/strava/credentials";

export async function sourcesOffered(
  user: { id: string; onboardingCompletedAt: Date | null },
  origin: string | null,
): Promise<boolean> {
  if (user.onboardingCompletedAt !== null) return true;
  if (origin === null || origin.startsWith("https://")) return true;
  const [own, ...shared] = await Promise.all([
    prisma.user.findUnique({
      where: { id: user.id },
      select: {
        withingsClientIdEncrypted: true,
        whoopClientIdEncrypted: true,
        googleHealthClientIdEncrypted: true,
      },
    }),
    getPolarClientCredentials(user.id),
    getOuraClientCredentials(user.id),
    getStravaClientCredentials(user.id),
  ]);
  return [...Object.values(own ?? {}), ...shared].some(Boolean);
}
