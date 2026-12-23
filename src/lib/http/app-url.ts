/**
 * The public address the operator configured: `APP_URL`, then
 * `NEXT_PUBLIC_APP_URL`. Environment only; a caller that may fall back to the
 * request it is answering uses `publicLinkOrigin` in `./origin`.
 *
 * `docker-compose.yml` and `.env.example` fill both with
 * `http://localhost:3000`, so a loopback address usually means "not set yet".
 * It comes last: with only one of the two set, the real one counts.
 */
import { isLocalhostHost } from "@/lib/auth/client-transport";

type Env = Record<string, string | undefined>;

export function configuredAppUrls(env: Env = process.env): URL[] {
  const urls: URL[] = [];
  for (const value of [env.APP_URL, env.NEXT_PUBLIC_APP_URL]) {
    try {
      const url = new URL(value?.trim() ?? "");
      if (/^https?:$/.test(url.protocol)) urls.push(url);
    } catch {
      // unset or unusable
    }
  }
  return [
    ...urls.filter((url) => !isLocalhostHost(url.host)),
    ...urls.filter((url) => isLocalhostHost(url.host)),
  ];
}
