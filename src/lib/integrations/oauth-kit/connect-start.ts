/**
 * Starting an OAuth connect: resolve the record's provider app, mint the
 * state, and build the consent URL. One implementation for every way a
 * connect starts, the person's own browser navigation (`GET
 * /api/<provider>/connect`) and a guardian's request for a managed profile
 * (`POST /api/record-settings/integrations/<provider>/connect`).
 *
 * The state names exactly one record, `userId`, and is either HMAC-signed
 * (Oura, Polar, Strava; `src/lib/oauth/signed-state.ts`) or a ten-minute
 * server-side ledger row (Withings, WHOOP, Google Health). It is set twice:
 * as the `state` URL parameter and as an httpOnly cookie, and the callback
 * requires both to agree before anything else.
 */
import type { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { shouldEmitSecureCookie } from "@/lib/auth/secure-cookie";
import { getEvent } from "@/lib/logging/context";
import {
  OAUTH_STATE_TTL_MS,
  mintSignedState,
  oauthStateCookieName,
} from "@/lib/oauth/signed-state";
import { withingsOAuth } from "@/lib/withings/oauth";
import { getUserWithingsCredentials } from "@/lib/withings/credentials";
import {
  WITHINGS_OAUTH_STATE_COOKIE,
  WITHINGS_OAUTH_STATE_TTL_MS,
  mintWithingsOAuthStateNonce,
} from "@/lib/withings/oauth-state";
import { whoopOAuth } from "@/lib/whoop/oauth";
import { getUserWhoopCredentials } from "@/lib/whoop/credentials";
import {
  WHOOP_OAUTH_STATE_COOKIE,
  WHOOP_OAUTH_STATE_TTL_MS,
  mintWhoopOAuthStateNonce,
} from "@/lib/whoop/oauth-state";
import { googleHealthOAuth } from "@/lib/google-health/oauth";
import { generatePkcePair } from "./pkce";
import { getUserGoogleHealthCredentials } from "@/lib/google-health/credentials";
import {
  GOOGLE_HEALTH_OAUTH_STATE_COOKIE,
  GOOGLE_HEALTH_OAUTH_STATE_TTL_MS,
  mintGoogleHealthOAuthStateNonce,
} from "@/lib/google-health/oauth-state";
import { ouraOAuth } from "@/lib/oura/oauth";
import { getOuraClientCredentials } from "@/lib/oura/credentials";
import { polarOAuth } from "@/lib/polar/oauth";
import { getPolarClientCredentials } from "@/lib/polar/credentials";
import { stravaOAuth } from "@/lib/strava/oauth";
import { getStravaClientCredentials } from "@/lib/strava/credentials";
import type { OAuthKitProvider } from "./token";
import { RedirectUriConfigError } from "./redirect-uri";

export interface ConnectStateCookie {
  readonly name: string;
  readonly value: string;
  readonly maxAgeSeconds: number;
}

export type ConnectStartResult =
  | {
      readonly ok: true;
      readonly authorizationUrl: string;
      readonly cookie: ConnectStateCookie;
    }
  | {
      readonly ok: false;
      readonly reason: ConnectStartFailure;
    };

/**
 * Why a connect could not start. Every one is something the person or the
 * operator can act on, so a connect route turns it into a message, never a 500:
 *   - `nocreds`: no provider app on the record or the deployment;
 *   - `credentials`: an app is stored but cannot be decrypted (the encryption
 *     key changed since it was saved); saving it again fixes it;
 *   - `redirect_uri`: the callback address cannot be built from the
 *     configuration (unset, malformed, wrong path, origin mismatch);
 *   - `redirect_https`: the callback address is plain http on a host that is
 *     not loopback, which the provider refuses too;
 *   - `connect`: anything else, such as the state row failing to store.
 */
export type ConnectStartFailure =
  "nocreds" | "credentials" | "redirect_uri" | "redirect_https" | "connect";

/** The stored provider app exists but could not be read. */
class ClientAppUnreadableError extends Error {
  constructor(cause: unknown) {
    super("The stored provider app could not be decrypted", { cause });
    this.name = "ClientAppUnreadableError";
  }
}

async function readClientApp<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (err) {
    throw new ClientAppUnreadableError(err);
  }
}

function failureReason(err: unknown): ConnectStartFailure {
  if (err instanceof ClientAppUnreadableError) return "credentials";
  if (err instanceof RedirectUriConfigError) {
    return err.problem === "https" ? "redirect_https" : "redirect_uri";
  }
  return "connect";
}

export interface ConnectStartOptions {
  /** WHOOP only: a validated native return scheme, carried on the ledger row. */
  readonly returnScheme?: string | null;
}

/**
 * Can the record resolve a provider app (its own or the deployment's)? An app
 * that is stored but cannot be decrypted counts as present: the connect then
 * reports `credentials` rather than lending a guardian's app over it.
 */
export async function recordHasClientApp(
  provider: OAuthKitProvider,
  userId: string,
): Promise<boolean> {
  try {
    return await resolvesClientApp(provider, userId);
  } catch {
    return true;
  }
}

async function resolvesClientApp(
  provider: OAuthKitProvider,
  userId: string,
): Promise<boolean> {
  switch (provider) {
    case "withings":
      return (await getUserWithingsCredentials(userId)) !== null;
    case "whoop":
      return (await getUserWhoopCredentials(userId)) !== null;
    case "google-health":
      return (await getUserGoogleHealthCredentials(userId)) !== null;
    case "oura":
      return (await getOuraClientCredentials(userId)) !== null;
    case "polar":
      return (await getPolarClientCredentials(userId)) !== null;
    case "strava":
      return (await getStravaClientCredentials(userId)) !== null;
  }
}

function signedStart(
  provider: "oura" | "polar" | "strava",
  userId: string,
  url: (state: string) => string,
): ConnectStartResult {
  const state = mintSignedState(provider, userId);
  return {
    ok: true,
    authorizationUrl: url(state),
    cookie: {
      name: oauthStateCookieName(provider),
      value: state,
      maxAgeSeconds: Math.floor(OAUTH_STATE_TTL_MS / 1000),
    },
  };
}

/**
 * Store the ledger row. The consent URL is built by the caller before the
 * row is written, so a configuration that cannot produce one leaves no row.
 */
async function ledgerStart(
  write: () => Promise<unknown>,
  cookie: ConnectStateCookie,
  authorizationUrl: string,
): Promise<ConnectStartResult> {
  await write();
  return { ok: true, authorizationUrl, cookie };
}

/**
 * Mint the state for `userId` and build the provider's consent URL. Never
 * throws: every failure comes back as a `ConnectStartFailure`, and the error
 * itself is recorded on the request's wide event.
 */
export async function startOAuthConnect(
  provider: OAuthKitProvider,
  userId: string,
  opts: ConnectStartOptions = {},
): Promise<ConnectStartResult> {
  try {
    return await mintConnect(provider, userId, opts);
  } catch (err) {
    getEvent()?.setError(err);
    return { ok: false, reason: failureReason(err) };
  }
}

async function mintConnect(
  provider: OAuthKitProvider,
  userId: string,
  opts: ConnectStartOptions,
): Promise<ConnectStartResult> {
  switch (provider) {
    case "withings": {
      const creds = await readClientApp(() =>
        getUserWithingsCredentials(userId),
      );
      if (!creds) return { ok: false, reason: "nocreds" };
      const nonce = mintWithingsOAuthStateNonce();
      return ledgerStart(
        () =>
          prisma.withingsOAuthState.create({
            data: {
              nonce,
              userId,
              expiresAt: new Date(Date.now() + WITHINGS_OAUTH_STATE_TTL_MS),
            },
          }),
        {
          name: WITHINGS_OAUTH_STATE_COOKIE,
          value: nonce,
          maxAgeSeconds: Math.floor(WITHINGS_OAUTH_STATE_TTL_MS / 1000),
        },
        withingsOAuth.authorizationUrl(nonce, creds),
      );
    }
    case "whoop": {
      const creds = await readClientApp(() => getUserWhoopCredentials(userId));
      if (!creds) return { ok: false, reason: "nocreds" };
      const nonce = mintWhoopOAuthStateNonce();
      return ledgerStart(
        () =>
          prisma.whoopOAuthState.create({
            data: {
              nonce,
              userId,
              expiresAt: new Date(Date.now() + WHOOP_OAUTH_STATE_TTL_MS),
              returnScheme: opts.returnScheme ?? null,
            },
          }),
        {
          name: WHOOP_OAUTH_STATE_COOKIE,
          value: nonce,
          maxAgeSeconds: Math.floor(WHOOP_OAUTH_STATE_TTL_MS / 1000),
        },
        whoopOAuth.authorizationUrl(nonce, creds),
      );
    }
    case "google-health": {
      const creds = await readClientApp(() =>
        getUserGoogleHealthCredentials(userId),
      );
      if (!creds) return { ok: false, reason: "nocreds" };
      const nonce = mintGoogleHealthOAuthStateNonce();
      const { verifier, challenge } = generatePkcePair();
      return ledgerStart(
        () =>
          prisma.googleHealthOAuthState.create({
            data: {
              nonce,
              userId,
              codeVerifier: verifier,
              expiresAt: new Date(
                Date.now() + GOOGLE_HEALTH_OAUTH_STATE_TTL_MS,
              ),
            },
          }),
        {
          name: GOOGLE_HEALTH_OAUTH_STATE_COOKIE,
          value: nonce,
          maxAgeSeconds: Math.floor(GOOGLE_HEALTH_OAUTH_STATE_TTL_MS / 1000),
        },
        googleHealthOAuth.authorizationUrl(nonce, creds, challenge),
      );
    }
    case "oura": {
      const creds = await readClientApp(() => getOuraClientCredentials(userId));
      if (!creds) return { ok: false, reason: "nocreds" };
      return signedStart("oura", userId, (s) =>
        ouraOAuth.authorizationUrl(s, creds),
      );
    }
    case "polar": {
      const creds = await readClientApp(() =>
        getPolarClientCredentials(userId),
      );
      if (!creds) return { ok: false, reason: "nocreds" };
      return signedStart("polar", userId, (s) =>
        polarOAuth.authorizationUrl(s, creds),
      );
    }
    case "strava": {
      const creds = await readClientApp(() =>
        getStravaClientCredentials(userId),
      );
      if (!creds) return { ok: false, reason: "nocreds" };
      return signedStart("strava", userId, (s) =>
        stravaOAuth.authorizationUrl(s, creds),
      );
    }
  }
}

/** Set the state cookie a started connect needs on its response. */
export function setConnectStateCookie(
  response: NextResponse,
  cookie: ConnectStateCookie,
): NextResponse {
  response.cookies.set(cookie.name, cookie.value, {
    httpOnly: true,
    secure: shouldEmitSecureCookie(),
    sameSite: "lax",
    maxAge: cookie.maxAgeSeconds,
    path: "/",
  });
  return response;
}
