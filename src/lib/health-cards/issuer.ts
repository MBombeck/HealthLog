/**
 * The issuer of a SMART Health Card (#1437): this instance's public origin.
 *
 * A verifier takes `iss` from the card and fetches `<iss>/.well-known/jwks.json`
 * to check the signature, so `iss` must be the address the instance is reached
 * at from the outside. It comes from the operator's configuration
 * (`APP_URL`, then `NEXT_PUBLIC_APP_URL`) and never from the request: the
 * `Host` header is the caller's to choose, and a card stamped with a host the
 * caller chose would point a verifier at whoever answered there.
 *
 * The specification requires `https` and no trailing slash. An instance served
 * over plain HTTP (a LAN or VPN-only self-host) cannot issue: there is no
 * issuer URL a phone could verify against, and a card that can never verify is
 * worse than none.
 */

/** Why no issuer could be resolved. */
export type IssuerRefusal = "not_configured" | "not_https";

export type IssuerResolution =
  { ok: true; iss: string } | { ok: false; reason: IssuerRefusal };

export function resolveHealthCardIssuer(
  env: Record<string, string | undefined> = process.env,
): IssuerResolution {
  for (const value of [env.APP_URL, env.NEXT_PUBLIC_APP_URL]) {
    const trimmed = value?.trim();
    if (!trimmed) continue;
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      continue;
    }
    if (url.protocol !== "https:") return { ok: false, reason: "not_https" };
    // The key set lives at the origin's root, so the issuer is the origin:
    // a path in APP_URL would name a JWKS location nothing serves.
    return { ok: true, iss: url.origin };
  }
  return { ok: false, reason: "not_configured" };
}
