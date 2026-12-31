/**
 * OpenAPI route table — auth surface (login, passkey verify, token refresh).
 *
 * Also the home of `/api/tokens` and `/api/tokens/{id}`: they sit outside the
 * `/api/auth` prefix but a Bearer token is a sign-in credential like a passkey
 * or a session, and splitting the credential lifecycle across two modules is
 * how one half of it stops being maintained.
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`.
 * Schemas come from `src/lib/validations/*` where shared with the
 * runtime request parsing, so the wire contract stays single-source.
 */
import { HANDOVER_METHODS, claimSsoSchema } from "@/lib/validations/claim-sso";
import { PASSWORD_STRENGTH_MAX_LENGTH } from "@/lib/zxcvbn-i18n";
import { z } from "zod/v4";
import type { ZodOpenApiObject } from "zod-openapi";
import {
  changePasswordSchema,
  passkeyRenameSchema,
  passwordStrengthRequestSchema,
  registerSchema,
  setupTokenSchema,
} from "@/lib/validations/auth";
// `PUT /api/auth/profile` and `PATCH /api/user/profile` are two doors onto one
// `applyProfileUpdate` call, so they take one body and publish one component.
import { profileUpdateRequest } from "./profile";
import {
  mfaVerifySchema,
  totpConfirmSchema,
  mfaDisableSchema,
  ssoSecondFactorSchema,
  mfaWebauthnRegisterVerifySchema,
  mfaWebauthnRenameSchema,
  mfaWebauthnLoginOptionsSchema,
  mfaWebauthnLoginVerifySchema,
} from "@/lib/validations/mfa";
import { oidcNativeTokenSchema } from "@/lib/validations/oidc-native";
import {
  createDocumentTokenSchema,
  createMeasurementTokenSchema,
  updateMeasurementTokenSchema,
  createWorkoutTokenSchema,
  createEnvironmentHomeTokenSchema,
} from "@/lib/validations/tokens";
import { nativeHandoffTokenSchema } from "@/lib/validations/native-handoff";
import {
  stepUpMintSchema,
  stepUpOptionsSchema,
} from "@/lib/validations/step-up";
import {
  dataEnvelope,
  profileEmailRateLimitResponse,
  notFoundResponse,
  stdResponses,
  errorEnvelope,
  loginPasswordSchema,
  validationIssue,
  listEnvelope,
} from "./shared";
import { passkeyLoginOptionsSchema } from "@/lib/validations/auth";
import {
  claimPreviewSchema,
  claimSchema,
} from "@/lib/validations/managed-profile-handover";
import { HANDOVER_ACCESS_LEVELS } from "@/lib/managed-profiles/handover-access";
import { isoDateTime } from "@/lib/validations/datetime";
import { TOKEN_STATES } from "@/lib/auth/token-state";

// ── Sub-schemas owned here (route-specific shapes) ───────────────────

const passkeyLoginVerifyRequest = z
  .object({
    challengeId: z
      .string()
      .min(1)
      .describe("Server-issued WebAuthn challenge id."),
    credential: z
      .object({
        id: z.string(),
        rawId: z.string(),
        type: z.literal("public-key"),
        response: z.record(z.string(), z.unknown()),
        authenticatorAttachment: z
          .enum(["platform", "cross-platform"])
          .optional(),
        clientExtensionResults: z.record(z.string(), z.unknown()).optional(),
      })
      .describe("SimpleWebAuthn-style assertion response payload."),
  })
  .meta({
    id: "PasskeyLoginVerifyRequest",
    description:
      "Passkey assertion verification. Same native-client token issuance as the password path.",
  });

const refreshRequest = z
  .object({
    refreshToken: z
      .string()
      .min(1)
      .describe("Caller-presented refresh token (`hlr_<64hex>`)."),
    revoke: z
      .boolean()
      .optional()
      .describe("When true, revoke the supplied token instead of rotating."),
  })
  .meta({
    id: "RefreshTokenRequest",
    description:
      "Exchange a one-time-use refresh token for a fresh access + refresh pair.",
  });

/** Beside every `refreshTokenExpiresAt`. */
const sessionEndsAt = isoDateTime()
  .optional()
  .describe(
    "Since v1.51.0 (`auth.session-ends-at`). When this sign-in ends for good, present with a refresh token. Renewing moves `refreshTokenExpiresAt`, never this: the person has to sign in again by then, so an app can say so in time.",
  );

const accessRefreshBundle = z
  .object({
    user: z.object({ id: z.string(), username: z.string() }),
    token: z
      .string()
      .optional()
      .describe(
        "Access token (`hlk_<64hex>`); only present for native-policy callers. A browser caller gets the session cookie instead.",
      ),
    tokenExpiresAt: isoDateTime().optional(),
    refreshToken: z
      .string()
      .optional()
      .describe(
        "Refresh token (`hlr_<64hex>`); only present for native-policy callers.",
      ),
    refreshTokenExpiresAt: isoDateTime().optional(),
    sessionEndsAt,
  })
  .meta({
    id: "AccessRefreshBundle",
    description:
      "Native-client token bundle returned by login + refresh. Web cookie-only callers see only `user`.",
  });

// ── v1.23 second-factor (MFA) shapes ─────────────────────────────────

const mfaRequiredEnvelope = z
  .object({
    data: z.null(),
    error: z.null(),
    meta: z.object({
      mfaRequired: z.literal(true),
      mfaTicket: z
        .string()
        .describe(
          "Opaque, single-use, ~5-minute ticket to present to /api/auth/mfa/verify.",
        ),
      methods: z
        .array(z.enum(["totp", "recovery", "webauthn"]))
        .describe(
          "Second factors the account can complete the challenge with. `webauthn` is completed via /api/auth/mfa/webauthn/verify; the rest via /api/auth/mfa/verify.",
        ),
    }),
  })
  .meta({
    id: "MfaRequiredResponse",
    description:
      "Password accepted but a second factor is required. Not an error and not a session — no token is issued until /api/auth/mfa/verify succeeds.",
  });

const totpSetupResponse = z
  .object({
    otpauthUri: z
      .string()
      .describe("otpauth:// URI to render as a QR code (carries the secret)."),
    totpSecret: z
      .string()
      .describe("Base32 secret for manual entry. Pending until confirmed."),
  })
  .meta({ id: "TotpSetupResponse" });

const recoveryCodesResponse = z
  .object({
    enabled: z.boolean().optional(),
    recoveryCodes: z
      .array(z.string())
      .describe("Single-use recovery codes, shown once. Save them now."),
    recoveryCodesRemaining: z.number().int(),
  })
  .meta({ id: "MfaRecoveryCodesResponse" });

const mfaToggleResponse = z
  .object({ enabled: z.boolean() })
  .meta({ id: "MfaToggleResponse" });

// ── v1.23 active sessions + security activity shapes ──────────────────

const sessionListResponse = z
  .object({
    sessions: z.array(
      z.object({
        id: z.string(),
        device: z
          .string()
          .describe("Coarse device label derived from the User-Agent."),
        ipMasked: z
          .string()
          .nullable()
          .describe(
            "IP with the host portion masked — never the full address.",
          ),
        location: z
          .string()
          .nullable()
          .describe("Resolved coarse location, when available."),
        lastActiveAt: isoDateTime().nullable(),
        createdAt: isoDateTime(),
        isCurrent: z
          .boolean()
          .describe("True for the session making this request."),
      }),
    ),
  })
  .meta({ id: "SessionListResponse" });

const trustedDeviceListResponse = z
  .object({
    devices: z.array(
      z.object({
        id: z.string(),
        label: z
          .string()
          .nullable()
          .describe("Coarse, IP-free device label (e.g. 'Firefox on macOS')."),
        createdAt: isoDateTime(),
        lastUsedAt: isoDateTime(),
        expiresAt: isoDateTime(),
        isCurrent: z
          .boolean()
          .describe("True for the device making this request."),
      }),
    ),
  })
  .meta({ id: "TrustedDeviceListResponse" });

const signOutEverywhereResponse = z
  .object({
    sessionsRevoked: z
      .number()
      .int()
      .describe("Number of OTHER sessions removed (the current one is kept)."),
    accessTokensRevoked: z
      .number()
      .int()
      .describe(
        "Tokens revoked: the access tokens of other device logins plus every programmatic token (connector, measurement, document), never the caller's own.",
      ),
    connectorsRevoked: z
      .number()
      .int()
      .describe("Connected AI-assistant (MCP OAuth) connections revoked."),
    shareLinksRevoked: z
      .number()
      .int()
      .describe(
        "Clinician share links revoked; 0 when `keepShareLinks=1` was sent.",
      ),
    pendingInvitesRevoked: z
      .number()
      .int()
      .describe(
        "Record-sharing invitations this account offered that nobody had accepted yet, now withdrawn (`revokedBy: GRANTOR`).",
      ),
    grantsKept: z
      .array(
        z.object({
          id: z
            .string()
            .describe("The grant id, for DELETE /api/account/grants/{id}."),
          account: z.object({
            id: z.string(),
            username: z.string(),
            displayName: z.string().nullable(),
          }),
          access: z.enum(["READ", "WRITE", "MANAGE"]),
        }),
      )
      .describe(
        "Accepted grants this account gave that are still live. Signing out does not end them, because each is a person the owner chose and ending one silently could cut off a carer; they are listed so a client can show who can still read the record and offer to end each with DELETE /api/account/grants/{id}.",
      ),
  })
  .meta({ id: "SignOutEverywhereResponse" });

const securityActivityResponse = z
  .object({
    events: z.array(
      z.object({
        action: z
          .string()
          .describe("Audit action name, e.g. auth.login.password."),
        createdAt: isoDateTime(),
        location: z.string().nullable(),
        ipMasked: z.string().nullable().describe("Host-masked IP."),
        carrier: z.string().nullable(),
      }),
    ),
  })
  .meta({ id: "SecurityActivityResponse" });

// ── v1.23 WebAuthn second-factor + status shapes ─────────────────────

const webauthnCredentialInfo = z
  .object({
    id: z.string(),
    name: z.string(),
    createdAt: isoDateTime(),
    lastUsedAt: isoDateTime().nullable(),
  })
  .meta({ id: "WebauthnMfaCredentialInfo" });

// ── Passkey list (primary sign-in credentials) ───────────────────────
// A DIFFERENT surface from `WebauthnMfaCredentialInfo` above: these are
// the credentials a passkey LOGIN asserts against, not the security keys
// registered as a second factor. The two lists are served by different
// routes and are never merged.

const passkeyInfo = z
  .object({
    id: z.string().describe("Row id; the handle for DELETE."),
    name: z.string().describe("User-supplied label, defaulting to “Passkey”."),
    credentialDeviceType: z
      .string()
      .describe(
        "Authenticator device type as reported at registration: `singleDevice` for a credential bound to one authenticator, `multiDevice` for a syncable one.",
      ),
    credentialBackedUp: z
      .boolean()
      .describe(
        "Whether the authenticator reported the credential as backed up (synced to the platform keychain) at registration time. Not re-read afterwards.",
      ),
    createdAt: isoDateTime().describe("Registered at."),
    lastUsedAt: isoDateTime()
      .nullable()
      .describe(
        "When this passkey last completed a verified assertion; null when it has never been used to sign in. Stamped on every successful login, so a client can render a real 'last used' rather than assuming never.",
      ),
  })
  .meta({ id: "PasskeyInfo" });

const passkeyListResponse = z
  .array(passkeyInfo)
  .meta({ id: "PasskeyListResponse" });

const mfaStatusResponse = z
  .object({
    totp: z.object({ enabled: z.boolean() }),
    recoveryCodesRemaining: z.number().int(),
    webauthn: z.array(webauthnCredentialInfo),
    passkeyNudgeDismissed: z.boolean(),
    proofMethods: z
      .array(z.enum(["password", "oidc", "totp", "webauthn", "passkey"]))
      .describe(
        "The ways this account can confirm it is you, the same list a recent-proof refusal names in `meta.methods`. `password` and `oidc` only on an account without a second factor; `oidc` is a browser round trip to the identity provider (`GET /api/auth/oidc/reproof`) and is never offered to a token.",
      ),
    ssoSecondFactor: z
      .object({
        choosable: z
          .boolean()
          .describe(
            "Whether the account may choose (PUT /api/auth/me/sso-second-factor): single sign-on is configured, the account has a linked identity and an authenticator app or security key, and no MFA policy covers it.",
          ),
        askAtSsoSignIn: z
          .boolean()
          .describe(
            "Whether a browser single sign-on sign-in asks for the account's own second factor (a native one always does). Always true while `choosable` is false.",
          ),
      })
      .describe(
        "The account's choice for its own second factor at single sign-on. Password sign-ins and step-up always ask for the factor regardless.",
      ),
  })
  .meta({ id: "MfaStatusResponse" });

const ssoSecondFactorResponse = z
  .object({ choice: z.enum(["APP", "PROVIDER"]) })
  .meta({ id: "SsoSecondFactorResponse" });

const webauthnOptionsResponse = z
  .object({
    options: z
      .record(z.string(), z.unknown())
      .describe("SimpleWebAuthn options to pass to the browser ceremony."),
    challengeId: z.string().describe("Server-issued challenge id."),
  })
  .meta({ id: "WebauthnOptionsResponse" });

const successFlagResponse = z
  .object({ success: z.boolean() })
  .meta({ id: "AuthSuccessFlagResponse" });

/**
 * Shared tail for every route the step-up elevation can unlock. Kept in one
 * place so the published contract cannot describe the set inconsistently.
 */
const MFA_MANAGEMENT_AUTH_NOTE =
  " Accepts a cookie session, or a Bearer token presenting a single-use elevation from POST /api/auth/step-up in the `X-Step-Up` header; a Bearer token alone is still refused.";

const ENROLLMENT_PROOF_NOTE =
  "\n\nAdding a factor needs a fresh proof, not just a session. On the Bearer path the elevation is that proof: a password-proved one is enough on an account without a second factor, and on an account that already has one the elevation must come from that factor or a passkey. On the cookie path, for an account without a second factor, the request passes when the session signed in, or completed a passkey sign-in, within the last five minutes; otherwise the body must carry a proof in the shape POST /api/auth/step-up takes (`password`, or a passkey assertion begun at POST /api/auth/passkey/register-options). For an account that already has a second factor, only that factor counts: a second factor completed within the last five minutes, or a `totp` code, security-key or passkey assertion in the body. A password or a young session (for example one that skipped the factor on a remembered browser) is not enough there. Without one the answer is 401 `auth.reproof.required` with `meta.methods` naming the proofs the account can give; a proof that does not verify is 401 `auth.reproof.failed` and is audited. Proofs draw on the account's shared re-proof budget of five per fifteen minutes (429 once spent), the same budget as the step-up mint.";

const enrollmentProofResponses = {
  "401": {
    description:
      "No session or elevation; or, on the cookie path, `auth.reproof.required` (no recent sign-in and no proof in the body) or `auth.reproof.failed` (the proof did not verify).",
    content: { "application/json": { schema: errorEnvelope } },
  },
} as const;

// ── v1.30.34 step-up elevation (Bearer transport) ────────────────────

const stepUpOptionsResponse = z
  .object({
    options: z
      .record(z.string(), z.unknown())
      .describe("SimpleWebAuthn assertion options for the caller's passkeys."),
    challengeId: z.string(),
  })
  .meta({ id: "StepUpOptionsResponse" });

const stepUpMintResponse = z
  .object({
    elevation: z
      .string()
      .describe(
        "Opaque single-use elevation (`hle_<64hex>`). Present it in the `X-Step-Up` header on ONE second-factor-management call. Returned exactly once; store it in memory only.",
      ),
    expiresAt: isoDateTime(),
    expiresInSeconds: z.number().int(),
    method: z
      .enum(["password", "totp", "webauthn", "passkey"])
      .describe("The factor that was re-proved."),
    satisfiesFreshFactor: z
      .boolean()
      .describe(
        "Whether this elevation reaches the fresh-factor routes (MFA disable, recovery-code regeneration, security-key removal). False for a password proof — mirroring the web, where a password login never marks a session second-factor-verified.",
      ),
  })
  .meta({ id: "StepUpMintResponse" });

// ── Sign-out, pre-session discovery, API tokens ──────────────────────
// Seven operations that shipped without ever entering the registry. The drift
// gate compares the registry against the YAML and never the ROUTES against the
// registry, so a route that was simply never registered stayed invisible to it.

const logoutResponse = z
  .object({
    loggedOut: z
      .literal(true)
      .describe(
        "Always true. The endpoint has no failure the caller acts on: it answers the same whether a cookie was cleared, a token was revoked, or neither was there.",
      ),
  })
  .meta({ id: "LogoutResponse" });

const oidcStatusResponse = z
  .object({
    enabled: z
      .boolean()
      .describe("An OIDC provider is configured on this instance."),
    buttonLabel: z
      .string()
      .nullable()
      .describe(
        "Operator-set label for the SSO button (`OIDC_BUTTON_LABEL`, defaulting to “Single Sign-On”). Null when no provider is configured.",
      ),
    only: z
      .boolean()
      .describe(
        "`OIDC_ONLY=true` — password and passkey login are refused with 403 `oidc_only`. A client that offers those controls anyway strands the user.",
      ),
    nativeReturnPath: z
      .string()
      .nullable()
      .optional()
      .describe(
        "The path of the native sign-in's opt-in https return, `/auth/native-return`, a fixed constant. Present (non-null) only when SSO is configured and the instance is served over https (`NEXT_PUBLIC_APP_URL`). An app build that carries an associated domain for this host may then start the native leg with `return=https` on GET /api/auth/oidc/login and receive the callback on `https://<this host><nativeReturnPath>` with the same parameters the custom scheme carries. Null or absent: use the scheme. Servers before v1.48.0 omit the field.",
      ),
  })
  .meta({ id: "OidcStatusResponse" });

const registrationStatusResponse = z
  .object({
    registrationEnabled: z
      .boolean()
      .describe(
        "Whether open self-registration is on. An operator who turned it off can still admit a signup through an invite token.",
      ),
    sessionCookieSecure: z
      .boolean()
      .describe(
        "Whether this server issues its session cookies with the `Secure` flag (`SESSION_COOKIE_SECURE`, else on in production). A browser on a plain `http://` page cannot keep such a cookie; the web login page compares this with its own scheme before any credential is sent.",
      ),
    setupRequired: z
      .boolean()
      .describe(
        "The instance has no account yet. The first account becomes its admin and needs the setup token: in the `setupToken` field of POST /api/auth/register, or proven first through POST /api/auth/register/setup (which a first single sign-on needs). Servers before v1.50 omit the field.",
      ),
    setupProven: z
      .boolean()
      .describe(
        "This browser has proven the setup token through POST /api/auth/register/setup within the last 30 minutes. Always false once an account exists.",
      ),
  })
  .meta({ id: "RegistrationStatusResponse" });

const setupTokenRequest = setupTokenSchema.meta({
  id: "SetupTokenRequest",
  description:
    "The instance's setup token: `SETUP_TOKEN` from the server's environment, or the `hlu_` token every server process prints to its log at start while the instance has no account.",
});

const passwordStrengthRequest = passwordStrengthRequestSchema.meta({
  id: "PasswordStrengthRequest",
  description:
    "The password as typed, at most 256 characters (every longer one scores 4).",
});

const passwordStrengthResponse = z
  .object({
    score: z
      .number()
      .int()
      .min(0)
      .max(4)
      .describe("zxcvbn's score, 0 (guessable) to 4 (very hard to guess)."),
    warning: z
      .string()
      .describe(
        "zxcvbn's English warning, empty when there is none. Clients translate it.",
      ),
    suggestions: z
      .array(z.string())
      .describe("zxcvbn's English suggestions. Clients translate them."),
  })
  .meta({ id: "PasswordStrengthResponse" });

const setupProvenResponse = z
  .object({ proven: z.literal(true) })
  .meta({ id: "SetupProvenResponse" });

/**
 * The browser sign-in refusal for a page whose session cookie cannot stick.
 * Only ever returned to a caller that sent `clientTransport`.
 */
const insecureTransportResponse = {
  description:
    'Refused before anything was checked or spent: the request stated `clientTransport.protocol: "http"` on a non-loopback host while this server issues `Secure` session cookies, so the browser would drop the session. `meta.errorCode` = `auth.session.insecure_transport`, `meta.sessionCookieSecure` = `true`. No password was verified, no MFA ticket was minted or consumed, no code was spent. A request without `clientTransport` (the iOS app, scripts) is never refused this way.',
  content: { "application/json": { schema: errorEnvelope } },
};

const apiTokenInfo = z
  .object({
    id: z.string().describe("Row id; the handle for DELETE."),
    name: z.string(),
    permissions: z
      .array(z.string())
      .describe(
        'The token\'s scope list. `["*"]` is cookie-equivalent (what a native login mints); anything else is narrow and reaches only the routes that name it. Admin endpoints are cookie-only and are reachable by no token at any scope.',
      ),
    lastUsedAt: isoDateTime()
      .nullable()
      .describe("Stamped fire-and-forget on use; null for an unused token."),
    expiresAt: isoDateTime()
      .nullable()
      .describe(
        "Null for a token without an expiry: it works until it is revoked. Only integration tokens that read nothing of the record can have none.",
      ),
    createdAt: isoDateTime(),
    revoked: z
      .boolean()
      .describe(
        "Revoked tokens stay in the list rather than disappearing, so a client must filter on this rather than treat presence as validity.",
      ),
    state: z
      .enum(TOKEN_STATES)
      .describe(
        "Where the token stands, resolved by the server: `revoked` wins over `expired`, and `expired` holds from the instant `expiresAt` is reached, the same rule the Bearer check refuses it by. Show it; do not recompute it from `expiresAt`.",
      ),
    mirrorToAppleHealth: z
      .boolean()
      .describe(
        "A measurement token's Apple Health setting: whether the HealthLog app writes the readings this token sent into Apple Health. Changed with `PATCH /api/tokens/{id}`; false on every other token.",
      ),
  })
  .meta({ id: "ApiTokenInfo" });

const updateMeasurementTokenRequest = updateMeasurementTokenSchema.meta({
  id: "UpdateMeasurementTokenRequest",
  description:
    "The one setting a measurement token has. Strict: any other key is refused 422.",
});

const updateMeasurementTokenResponse = z
  .object({ id: z.string(), mirrorToAppleHealth: z.boolean() })
  .meta({ id: "UpdateMeasurementTokenResponse" });

const measurementTokenSummaryResponse = z
  .object({
    unattributedReadings: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Live EXTERNAL readings that belong to no token: sent before readings were linked to their token, by an account that held more than one. No token's Apple Health setting reaches them.",
      ),
  })
  .meta({ id: "MeasurementTokenSummaryResponse" });

const apiTokenListResponse = z
  .array(apiTokenInfo)
  .meta({ id: "ApiTokenListResponse" });

const createMeasurementTokenRequest = createMeasurementTokenSchema.meta({
  id: "CreateMeasurementTokenRequest",
  description:
    "Mint a measurement-ingest Bearer. There is no `scope` field: this endpoint mints one shape and the permission array is a literal, so no request can widen it. `name` is what the token is listed under — name it after the thing you are pasting it into, because that is what you will be reading when you decide whether to revoke it. `expiresInDays` defaults to 365; `null` mints a token without an expiry, which works until it is revoked. `mirrorToAppleHealth` (default false) lets the HealthLog app write the token's readings into Apple Health; it can be changed later at `PATCH /api/tokens/{id}`.",
});

const createMeasurementTokenResponse = z
  .object({
    token: z
      .string()
      .describe(
        "The raw `hlk_` Bearer, RETURNED EXACTLY ONCE. It is stored only as an HMAC-SHA256 hash, so there is no way to retrieve it later; a client that does not capture it here has to mint a replacement. Treat it as a secret in logs, crash reports and analytics.",
      ),
    name: z.string(),
    expiresAt: isoDateTime()
      .nullable()
      .describe("Null when the token was minted without an expiry."),
  })
  .meta({
    id: "CreateMeasurementTokenResponse",
    description:
      "The one response that carries a usable measurement-ingest Bearer value.",
  });

const createWorkoutTokenRequest = createWorkoutTokenSchema.meta({
  id: "CreateWorkoutTokenRequest",
  description:
    "Mint a workout-ingest Bearer. No `scope` field: the endpoint mints one shape. `name` is what the token is listed under; name it after the bridge it is pasted into. `expiresInDays` defaults to 365; `null` mints a token without an expiry, which works until it is revoked.",
});

const createWorkoutTokenResponse = z
  .object({
    token: z
      .string()
      .describe(
        "The raw `hlk_` Bearer, RETURNED EXACTLY ONCE. It is stored only as an HMAC-SHA256 hash and cannot be retrieved later. Treat it as a secret.",
      ),
    name: z.string(),
    expiresAt: isoDateTime()
      .nullable()
      .describe("Null when the token was minted without an expiry."),
  })
  .meta({
    id: "CreateWorkoutTokenResponse",
    description:
      "The one response that carries a usable workout-ingest Bearer value.",
  });

const createEnvironmentHomeTokenRequest = createEnvironmentHomeTokenSchema.meta(
  {
    id: "CreateEnvironmentHomeTokenRequest",
    description:
      "Mint a home-switch Bearer. No `scope` field: the endpoint mints one shape. `name` is what the token is listed under; name it after the automation it is pasted into. `expiresInDays` defaults to 365; `null` mints a token without an expiry, which works until it is revoked.",
  },
);

const createEnvironmentHomeTokenResponse = z
  .object({
    token: z
      .string()
      .describe(
        "The raw `hlk_` Bearer, RETURNED EXACTLY ONCE. It is stored only as an HMAC-SHA256 hash and cannot be retrieved later. Treat it as a secret.",
      ),
    name: z.string(),
    expiresAt: isoDateTime()
      .nullable()
      .describe("Null when the token was minted without an expiry."),
  })
  .meta({
    id: "CreateEnvironmentHomeTokenResponse",
    description:
      "The one response that carries a usable home-switch Bearer value.",
  });

const createDocumentTokenRequest = createDocumentTokenSchema.meta({
  id: "CreateDocumentTokenRequest",
  description:
    "Mint a document-upload Bearer. No `scope` field: the endpoint mints one shape. `name` is what the token is listed under; name it after the system it is pasted into. `expiresInDays` defaults to 365; `null` mints a token without an expiry, which works until it is revoked.",
});

const createDocumentTokenResponse = z
  .object({
    token: z
      .string()
      .describe(
        "The raw `hlk_` Bearer, RETURNED EXACTLY ONCE. It is stored only as an HMAC-SHA256 hash and cannot be retrieved later. Treat it as a secret.",
      ),
    name: z.string(),
    expiresAt: isoDateTime()
      .nullable()
      .describe("Null when the token was minted without an expiry."),
  })
  .meta({
    id: "CreateDocumentTokenResponse",
    description:
      "The one response that carries a usable document-upload Bearer value.",
  });

// ── Registration, credential rotation, Codex device-auth ─────────────

const registerRequest = registerSchema.meta({
  id: "RegisterRequest",
  description:
    "Account creation. `timezone` is a hint, not a requirement — an unknown zone is replaced with the operator default rather than refused. `inviteToken` is consulted whenever it is present, and is the admission requirement only while self-registration is closed. `setupToken` is needed for the first account on an instance without one, unless this browser proved it through POST /api/auth/register/setup; it is ignored afterwards.",
});

const changePasswordRequest = changePasswordSchema.meta({
  id: "ChangePasswordRequest",
  description:
    "Password rotation. `newPassword` and `confirmPassword` must match, and `newPassword` must differ from the current one. The strength floor is 12 characters plus a scored check against the account's own username and email.",
});

const passkeyProviderProofRequest = z
  .object({ method: z.literal("oidc") })
  .meta({
    id: "PasskeyProviderProofRequest",
    description:
      "Take the session's recent identity-provider re-proof (GET /api/auth/oidc/reproof) as the proof. Accepted only for an account whose `proofMethods` list `oidc` and only within five minutes of that re-proof; otherwise 401 `auth.reproof.required` with `meta.methods`. Web only.",
  });

const passkeyReauthRequest = z
  .object({
    method: z
      .enum(["passkey", "webauthn"])
      .describe(
        "Which credential store to assert against: the account's primary passkeys, or its second-factor security keys.",
      ),
  })
  .meta({
    id: "PasskeyReauthRequest",
    description:
      "The re-proof arm of register-options. Recognised ONLY when `method` is the body's single key — adding any other property routes the request to the enrollment arm, where it will be read as a factor proof and almost certainly refused.",
  });

const passkeyRegisterVerifyRequest = z
  .object({
    challengeId: z
      .string()
      .describe("The challenge id returned by register-options."),
    credential: z
      .record(z.string(), z.unknown())
      .describe(
        "SimpleWebAuthn attestation response. `response.transports`, when the authenticator reports it, is stored as sent.",
      ),
  })
  .meta({
    id: "PasskeyRegisterVerifyRequest",
    description:
      "Finish a passkey enrollment. The handler reads these two fields directly rather than through a Zod schema; a missing one is a 422.",
  });

const registeredUserResponse = z
  .object({
    user: z.object({
      id: z.string(),
      username: z.string(),
      email: z.string().nullable(),
    }),
  })
  .meta({
    id: "RegisteredUserResponse",
    description:
      "The account that was created. No credential rides this response — a browser receives its session as a cookie; a native client receives no cookie and signs in afterwards through /api/auth/login.",
  });

const passwordChangedResponse = z
  .object({
    changed: z.literal(true),
    token: z
      .string()
      .optional()
      .describe(
        "Fresh access token (`hlk_<64hex>`); present only when the caller authenticated with a Bearer token. The token it called with is revoked by the change.",
      ),
    tokenExpiresAt: isoDateTime().optional(),
    refreshToken: z
      .string()
      .optional()
      .describe(
        "Fresh refresh token (`hlr_<64hex>`), the start of a new family for the calling device; present only for a cookie-less native Bearer caller. Its previous refresh token is revoked.",
      ),
    refreshTokenExpiresAt: isoDateTime().optional(),
    sessionEndsAt,
  })
  .meta({
    id: "PasswordChangedResponse",
    description:
      "A cookie caller sees only `changed` and receives a fresh session cookie. A Bearer caller receives no cookie; it gets the credentials to continue with in the body.",
  });

const authProfileUpdateResponse = z
  .object({
    id: z.string(),
    username: z.string(),
    email: z.string().nullable(),
    role: z.string(),
    heightCm: z.number().nullable(),
    dateOfBirth: z.string().nullable(),
    gender: z.string().nullable(),
    timezone: z.string().nullable(),
    fullName: z.string().nullable(),
    insurerName: z.string().nullable(),
    insurerIkNumber: z.string().nullable(),
    hasInsuranceNumber: z
      .boolean()
      .describe(
        "Whether an insurance number is stored. The number itself is encrypted at rest and is never returned — only its presence.",
      ),
    insuranceNumberCountry: z
      .string()
      .nullable()
      .describe(
        "ISO 3166-1 alpha-2 country whose rule the insurance number follows: DE (KVNR), AT (SVNR), CH (AHV number), NL (BSN) and FR (NIR) are checked against their check digit; every other country takes 3 to 30 letters, digits, spaces, hyphens or dots, as entered. A number stored without a country follows DE. Null when no number and no country is stored.",
      ),
    insuranceGroupNumber: z
      .string()
      .nullable()
      .describe(
        "The plan's group number beside a US member ID: 3 to 30 letters, digits, spaces, hyphens or dots. Kept only while the country is US; any other country clears it.",
      ),
    rejectedFields: z
      .array(validationIssue)
      .optional()
      .describe(
        "Present only on a PARTIAL success: the fields that were skipped while the rest of the patch was written. A 200 carrying this key means the save was incomplete — surface it, do not treat the response as a clean save. `code` is the validator code for a field that failed validation, or `rate_limited` for an email-address change that has spent the account's hourly budget; that one is not a bad value and the same address will be accepted once the window rolls over.",
      ),
  })
  .meta({
    id: "AuthProfileUpdateResponse",
    description:
      "The profile after the patch, as THIS path projects it. Deliberately named apart from `ProfileUpdateResponse`: PATCH /api/user/profile runs the same handler and answers a different field set — this one carries `id` and `role`, that one carries `displayName`, `locale`, `timeFormat`, `dateFormat` and `moodReminderEnabled`. Neither is a superset of the other. Field-by-field either way: a bad field is dropped and reported in `rejectedFields` rather than failing the whole request, unless EVERY supplied field was rejected.",
  });

const passkeyReauthOptionsResponse = z
  .object({
    options: z
      .record(z.string(), z.unknown())
      .describe("SimpleWebAuthn assertion options for the re-proof ceremony."),
    challengeId: z.string(),
    reauth: z
      .literal(true)
      .describe(
        "Marks this as the re-proof arm rather than the enrollment arm. Present only here.",
      ),
  })
  .meta({ id: "PasskeyReauthOptionsResponse" });

const codexDeviceStartResponse = z
  .object({
    userCode: z
      .string()
      .describe("Short code the person types on the verification page."),
    verificationUrl: z
      .url()
      .describe(
        "Where to type it — an OpenAI-hosted page, not a HealthLog one.",
      ),
    intervalSeconds: z
      .number()
      .int()
      .describe(
        "How often to call the poll endpoint. Honour it: the poll surface is limited to 60 calls per minute per user.",
      ),
  })
  .meta({
    id: "CodexDeviceStartResponse",
    description:
      "The user-facing half of a device-code grant. The device-auth id that pairs with it is NOT here — it is sealed into an encrypted, httpOnly, 15-minute cookie, so the poll can only be completed by the browser that started the flow.",
  });

const codexDevicePollResponse = z
  .object({
    status: z
      .enum(["pending", "connected"])
      .describe(
        "`pending` while the person has not approved yet — keep polling. `connected` once the credentials are stored; stop polling, the cookie is gone.",
      ),
  })
  .meta({ id: "CodexDevicePollResponse" });

// v1.42 (#959) — claiming a managed profile through its handover link.
const claimPreviewRequest = claimPreviewSchema.meta({
  id: "ProfileClaimPreviewRequest",
  description:
    "`token` is the `hlp_` token from the handover link. Sent in the body, never in a URL.",
});

const claimAccess = z
  .enum(HANDOVER_ACCESS_LEVELS)
  .meta({ id: "ProfileClaimGuardianAccess" });

const claimPreview = z
  .object({
    displayName: z
      .string()
      .nullable()
      .describe("The profile's name, as its guardians set it."),
    expiresAt: isoDateTime(),
    guardians: z
      .array(
        z.object({
          displayName: z
            .string()
            .nullable()
            .describe(
              "The guardian's display name; null when they set none. Never a login name or an id: the holder of the link has proved nothing yet.",
            ),
          proposal: claimAccess,
        }),
      )
      .describe(
        "Each guardian and the access they keep after the claim, as proposed. The new owner confirms or changes it after signing in.",
      ),
    methods: z
      .array(z.enum(HANDOVER_METHODS))
      .optional()
      .describe(
        "v1.43 — how this link can be redeemed: `password` and/or `sso`. Absent on older servers.",
      ),
    ssoProviderName: z
      .string()
      .nullable()
      .optional()
      .describe(
        'v1.43 — the identity provider\'s display name for the "Continue with …" button; null without one.',
      ),
  })
  .meta({ id: "ProfileClaimPreview" });

const claimSsoRequest = claimSsoSchema.meta({
  id: "ProfileClaimSsoRequest",
  description:
    "`token` is the `hlp_` token from the handover link, in the body; `username` follows the registration rules and may not start with `managed-`.",
});

const claimRequest = claimSchema.meta({
  id: "ProfileClaimRequest",
  description:
    "`token` is the `hlp_` token from the handover link, in the body. `username` follows the registration rules and may not start with `managed-`; `email` is required, because the account needs a way back in; `password` follows the registration password policy.",
});

/**
 * What a sign-in answers once the credential is proved and the account may
 * still not come in. `/api/auth/login` describes the same two beside its own.
 */
const signInRefused = {
  "403": {
    description:
      "The credential was accepted and the sign-in refused. `meta.errorCode` = `auth.account.deletion_pending`: the account is pending deletion and locked, `meta.purgeAt` is when it is erased. `meta.errorCode` = `auth.mfa.enrollment_required`, for a native caller only: a second-factor policy covers the account, it has no factor and its grace period is over; the person adds one in a browser and signs in again. No session and no token is issued.",
    content: { "application/json": { schema: errorEnvelope } },
  },
};

export const authPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/auth/claim/sso": {
    post: {
      // No credential: the token in the body is the credential.
      security: [],
      tags: ["Auth"],
      summary: "Claim a managed profile through single sign-on (v1.43)",
      description:
        "Web only. Checks the link and the username, sets a sealed claim cookie (`__Host-hl_claim`, or `hl_claim` where cookies are not `Secure`; 10 minutes, `httpOnly`) and answers where to continue: `/api/auth/oidc/login?intent=claim`. The OIDC callback binds the identity provider's subject to the profile and signs the new owner in; a subject already bound to an account, or a verified email another account holds, is refused there. Works on a single-sign-on-only instance. When the callback refuses, the browser lands on `/auth/claim?error=<reason>` with reason `claim_expired` (the link was used, withdrawn, replaced or expired in the meantime, or the cookie is missing, expired or belongs to another start), `claim_sso_subject_bound`, `claim_email_taken`, `claim_username_taken` (taken during the round trip), `claim_signed_in`, or one of the sign-in reasons (`oidc_denied`, `oidc_state`, `oidc_failed`, `oidc_rate_limited`, `oidc_disabled`); on success it lands on `/onboarding/handover`, where the new owner decides each guardian's access. The cookie is cleared either way. 404 `profile_claim.invalid` (no usable link) or `profile_claim.sso_unavailable` (no identity provider configured); 409 `profile_claim.taken` (username) or `auth.already_authenticated`; rate-limited per source address like the password claim.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: claimSsoRequest } },
      },
      responses: {
        "200": {
          description: "Continue at `redirectTo`.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ redirectTo: z.string() }),
                "ProfileClaimSsoEnvelope",
              ),
            },
          },
        },
        "404": {
          description:
            "`profile_claim.invalid` or `profile_claim.sso_unavailable`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description: "`profile_claim.taken` or `auth.already_authenticated`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/claim/preview": {
    post: {
      // No credential: the person claiming the profile has none yet. The
      // one-time token in the body is the credential.
      security: [],
      tags: ["Auth"],
      summary: "Preview a managed-profile handover link",
      description:
        "What a handover link would hand over: the profile's display name, the link's expiry, and each guardian's proposal. Anonymous; the token travels in the body. An unknown, expired, used or withdrawn token, and a link whose creator lost access, all answer the same 404. Rate-limited per source address. Since v1.43 answered on a single-sign-on-only instance too, with `methods` naming the ways in.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: claimPreviewRequest } },
      },
      responses: {
        "200": {
          description: "The preview.",
          content: {
            "application/json": {
              schema: dataEnvelope(claimPreview, "ProfileClaimPreviewEnvelope"),
            },
          },
        },
        "404": {
          description:
            "No usable link behind this token (`meta.errorCode: profile_claim.invalid`). Every failure class answers identically.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The request carries a signed-in session (`meta.errorCode: auth.already_authenticated`); sign out first.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/claim": {
    post: {
      // No credential: see the preview above.
      security: [],
      tags: ["Auth"],
      summary: "Claim a managed profile",
      description:
        "Turns the managed profile behind a handover link into the claimant's own account, in one transaction: sets the username, email and password on the profile's record, clears the managed marker, withdraws pending invitations, applies each guardian's proposed access, and resets the disclaimer, onboarding and AI consent so the new owner gives them personally. The new owner then decides each guardian's access on first sign-in (`/api/account/handover-decision`). No data moves. Signs the new owner in. Anonymous; the token travels in the body, every token failure answers the same 404, and five attempts per fifteen minutes per source address are allowed.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: claimRequest } },
      },
      responses: {
        "201": {
          description: "Claimed; the response sets the session cookie.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ userId: z.string(), username: z.string() }),
                "ProfileClaimEnvelope",
              ),
            },
          },
        },
        "403": {
          description:
            "The instance allows single sign-on only (`meta.errorCode: profile_claim.oidc_only_unsupported`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "404": {
          description:
            "No usable link behind this token (`meta.errorCode: profile_claim.invalid`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The request carries a signed-in session (`meta.errorCode: auth.already_authenticated`), or the username or email is taken (`meta.errorCode: profile_claim.taken`), or the page's transport cannot keep the session cookie (`auth.session.insecure_transport`, only with `clientTransport`; the link is not used up).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/login": {
    post: {
      // No credential: this operation is reachable before one exists.
      // The document-level default offers the Bearer token and the session
      // cookie as alternatives; an empty array is how OpenAPI says neither
      // is required. The list of paths allowed to say it lives in
      // `openapi-security-declaration-guard.test.ts`.
      security: [],
      tags: ["Auth"],
      summary: "Email-or-username login (password)",
      description:
        "Browser callers receive a session cookie. Native callers (X-Client-Type: native or HealthLog-iOS UA prefix) additionally receive a paired access + refresh token.\n\n" +
        "v1.23 — when the account has a confirmed second factor, the response carries no session/token. It returns HTTP 200 with `data: null, error: null` and `meta.mfaRequired: true` plus a single-use `meta.mfaTicket` and the `meta.methods` list. The client must POST the ticket + a code to `/api/auth/mfa/verify` to obtain the token bundle. Accounts without MFA are unchanged.\n\n" +
        "Two limits apply. Per source address, five attempts in fifteen minutes. Per account, failed passwords from a place the account has not signed in from before make the next attempt wait: five failures a day are free, then each one doubles the wait, from thirty seconds up to at most fifteen minutes. A place the account has signed in from is not counted and not held back: a remembered browser (trusted-device cookie), a phone that sends the `X-Device-Id` a login of this account was issued to, or an address a session or device login of this account came from in the last thirty days. Both answer 429 with `Retry-After`. An identifier that names no account is limited the same way, so a 429 says nothing about whether it exists.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: loginPasswordSchema } },
      },
      responses: {
        "409": insecureTransportResponse,
        "200": {
          description:
            "Login succeeded (token bundle / cookie) — or a second factor is required (`meta.mfaRequired`).",
          content: {
            "application/json": {
              schema: z.union([
                dataEnvelope(accessRefreshBundle, "LoginResponse"),
                mfaRequiredEnvelope,
              ]),
            },
          },
        },
        "403": {
          description:
            "Password login is disabled — the operator runs `OIDC_ONLY=true`. `meta.errorCode` = `oidc_only`; sign in through SSO instead. The one exception is a browser the SSO callback sent back with a pending link to confirm an existing account: it may sign in with that one account's password, which links the account. A sign-in to any other account on that browser is refused before its password is checked, so the answer is the same whether the password was right or wrong.\n\n" +
            "Also 403 `auth.account.deletion_pending`, after the password was proved and before a second factor is asked for: the account is pending deletion and locked. `meta.purgeAt` is when it is erased; an admin can undo the deletion until then. Every other sign-in surface (passkey, second-factor completion, the native token exchanges) refuses with the same code. A session, refresh token or API token issued before the deletion is revoked by it, so those answer 401 (`auth.refresh.revoked` on refresh), the same as for a signed-out session.\n\n" +
            "Also 403 `auth.mfa.enrollment_required` (v1.50), for a native caller only and after the password was proved: a second-factor policy (for admins, for everyone, or set on this account) covers the account, it has no factor, and its grace period is over. No token is issued; the person adds a factor in a browser (Settings > Security) and signs in again. The native web hand-off and SSO token exchanges refuse the same way. A browser sign-in still gets its session, which then reaches only the enrolment routes until a factor exists: every other route answers the same 403. A native sign-in token issued before the due date is not refused.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/mfa/verify": {
    post: {
      security: [],
      tags: ["Auth"],
      summary: "Complete a second-factor login challenge",
      description:
        "Presents the `mfaTicket` from the login `meta.mfaRequired` response plus a TOTP or recovery code. On success returns the SAME token bundle / session the password path issues, with the session marked second-factor-verified. The ticket is single-use; wrong codes are throttled and the ticket is burned at the attempt cap. After a single sign-on with the account's own factor, a browser response may carry `meta.ssoFactorChoice: true`: the page then asks once whether the identity provider already asks for a second step (PUT /api/auth/me/sso-second-factor). A token transport never carries it.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: mfaVerifySchema } },
      },
      responses: {
        "409": insecureTransportResponse,
        "200": {
          description:
            "Second factor verified — session + optional bearer issued.",
          content: {
            "application/json": {
              schema: dataEnvelope(accessRefreshBundle, "MfaVerifyResponse"),
            },
          },
        },
        ...signInRefused,
        ...stdResponses,
      },
    },
  },
  "/api/auth/oidc/native/token": {
    post: {
      tags: ["Auth"],
      security: [],
      summary: "Exchange a native OIDC handoff code for the token bundle",
      description:
        "The cookie-less native leg of the OIDC SSO flow. The iOS app opens `GET /api/auth/oidc/login?client=native&code_challenge=<S256>` inside an `ASWebAuthenticationSession`; the callback returns a one-time handoff code on `healthlog://oidc-callback?code=hlh_…` (or an `mfa_ticket` when the account has a second factor, completed at /api/auth/mfa/verify). This endpoint exchanges the code + its PKCE `codeVerifier` for the SAME native bundle password login issues.\n\n" +
        "Requires the native transport (no cookie, non-browser UA) — a browser is rejected. The code is single-use and expires in ~90 seconds; a replay of a consumed code revokes the pair the first exchange issued. A single generic 401 covers every invalid/expired/used/PKCE-mismatch case.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: oidcNativeTokenSchema } },
      },
      responses: {
        "200": {
          description: "Handoff accepted — native access + refresh bundle.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                accessRefreshBundle,
                "OidcNativeTokenResponse",
              ),
            },
          },
        },
        ...signInRefused,
        ...stdResponses,
      },
    },
  },
  "/api/auth/native/login": {
    get: {
      tags: ["Auth"],
      security: [],
      summary: "Start the first-party web-handoff login (browser navigation)",
      description:
        "First leg of the native web-handoff login (iOS #65). On a self-hosted domain the iOS app opens this URL inside an `ASWebAuthenticationSession` with its PKCE `code_challenge`, so the login runs in the instance's real web origin (fixing password autofill + passkeys). The endpoint validates the challenge, sets a short-lived encrypted state cookie carrying the challenge + a DB-clock start time, and 302-redirects to `/auth/login?flow=native`. It writes no database rows. Every error 302-redirects to `healthlog://login-callback?error=<reason>` (a closed set: `invalid_request`, `rate_limited`) — an error carries no code or session. Anonymous; rate-limited 10 / 15 min.",
      requestParams: {
        query: z.object({
          code_challenge: z
            .string()
            .min(43)
            .max(128)
            .describe(
              "The app's PKCE S256 challenge (RFC 7636). `plain` is unsupported.",
            ),
        }),
      },
      responses: {
        "302": {
          description:
            "Redirect to `/auth/login?flow=native` (state cookie set) on success, or to `healthlog://login-callback?error=<reason>` on failure.",
        },
      },
    },
  },
  "/api/auth/native/complete": {
    get: {
      tags: ["Auth"],
      summary:
        "Complete the web-handoff login and mint the code (browser navigation)",
      description:
        "Second leg of the native web-handoff login (iOS #65). After an interactive login on `/auth/login?flow=native`, the page navigates the browser here as a top-level GET. The endpoint validates the web session against the database, enforces the freshness binding (`session.createdAt >= startedAt`, both DB-clock — a pre-existing session is refused), mints a single-use PKCE-locked handoff code, deletes the state cookie, destroys the scaffold web session, and 302-redirects to `healthlog://login-callback?code=hlh_…`. The token pair never rides the URL; only the opaque code does. The app never calls this directly. Every failure 302-redirects to `healthlog://login-callback?error=<reason>` (`invalid_state`, `no_session`, `stale_session`, `rate_limited`). Rate-limited 20 / 15 min.",
      responses: {
        "302": {
          description:
            "Redirect to `healthlog://login-callback?code=hlh_…` on success, or `…?error=<reason>` on any failure.",
        },
      },
    },
  },
  "/api/auth/native/token": {
    post: {
      tags: ["Auth"],
      security: [],
      summary: "Exchange a web-handoff code for the token bundle",
      description:
        "Third leg of the native web-handoff login (iOS #65). The app exchanges the one-time handoff code from `healthlog://login-callback?code=hlh_…` plus its PKCE `codeVerifier` for the SAME native bundle password login issues.\n\n" +
        "Requires the native transport (no cookie, non-browser UA) — a browser is rejected. The code is single-use and expires in ~90 seconds; a replay of a consumed code revokes the pair the first exchange issued. The exchange is flow-gated: a code minted by the OIDC native leg is not redeemable here (and vice versa). A single generic 401 covers every invalid / expired / used / PKCE-mismatch / cross-flow case.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: nativeHandoffTokenSchema } },
      },
      responses: {
        "200": {
          description: "Handoff accepted — native access + refresh bundle.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                accessRefreshBundle,
                "NativeHandoffTokenResponse",
              ),
            },
          },
        },
        ...signInRefused,
        ...stdResponses,
      },
    },
  },
  "/api/auth/step-up/options": {
    post: {
      tags: ["Auth"],
      summary:
        "Begin a WebAuthn re-proof for a step-up elevation (Bearer only)",
      description:
        'Returns SimpleWebAuthn assertion options plus a challenge id to present at POST /api/auth/step-up. `method: "passkey"` scopes the assertion to the account\'s primary passkeys; `method: "webauthn"` to its registered second-factor security keys. Bearer-only: a cookie session is refused, because a browser re-proves its factor at login and carries the result on its session row. Returns 409 when the account has no credential of the requested kind — fall back to another arm of the mint.',
      requestBody: {
        required: true,
        content: { "application/json": { schema: stepUpOptionsSchema } },
      },
      responses: {
        "200": {
          description: "Assertion options issued.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                stepUpOptionsResponse,
                "StepUpOptionsEnvelope",
              ),
            },
          },
        },
        "409": {
          description: "No passkey registered on this account.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/step-up": {
    post: {
      tags: ["Auth"],
      summary: "Mint a single-use step-up elevation (Bearer only)",
      description:
        "Re-prove a factor and receive an opaque elevation that authorises exactly ONE second-factor-management call.\n\n" +
        "WHICH factor you re-prove decides WHAT the elevation reaches. `password` reaches the same routes a plain cookie session reaches. `totp`, `webauthn`, and `passkey` additionally satisfy the fresh-factor routes — MFA disable, recovery-code regeneration, security-key removal — which is precisely the set of ceremonies for which the web marks a session second-factor-verified. The response carries `satisfiesFreshFactor` so a client can choose the right ceremony up front rather than discovering the refusal after spending a proof. A recovery code is NOT accepted here; an account that has lost its authenticator manages its second factor on the web.\n\n" +
        "The elevation is bound to the exact token that minted it (another token, including the same account's, cannot redeem it), single-use, and valid for five minutes — the same window the cookie path uses. Present it as `X-Step-Up: hle_…` alongside the normal `Authorization: Bearer` header. It is spent only when the target route is about to act, so a 429, a 422, or a wrong code does not burn it.\n\n" +
        "Presenting the token alone mints nothing: the body must carry a fresh factor proof. Every failure — wrong password, no password set on an SSO-provisioned account, an assertion for another account, a stale challenge, a replayed TOTP step — returns the same 401 with the same prose, and is audited server-side. Rate-limited per source address and per account (5 / 15 min); the per-account budget is shared with the web's credential-enrollment proofs. A `totp` proof counts only from an authenticator whose enrollment was confirmed: a code from a pending secret is refused like a wrong one.\n\n" +
        "Accepting routes (the complete set): POST /api/auth/me/mfa/totp/setup; POST /api/auth/me/mfa/totp/confirm; POST /api/auth/me/mfa/disable; POST /api/auth/me/mfa/recovery-codes/regenerate; POST /api/auth/me/mfa/webauthn/register/options; POST /api/auth/me/mfa/webauthn/register/verify; PATCH and DELETE /api/auth/me/mfa/webauthn/{id}; DELETE /api/settings/account; DELETE /api/settings/data; GET /api/export/full-backup; POST /api/export/encrypted. The last three MFA routes, disable, and both erasure routes require a fresh-factor proof. The two whole-record exports take any elevation on an account without a second factor and a fresh-factor one on an account with one; the full backup requires an elevation on every Bearer call, the encrypted export only on an account with a second factor. GET /api/auth/me/mfa needs no elevation at all. Nothing else accepts one — admin endpoints stay cookie-only.\n\n" +
        "The two erasure routes joined the set so an account with a second factor can be deleted from a native app: their gate was cookie-only, which left an enrolled user unable to delete their own account from the app at all. They take the elevation the same way as the rest — fresh factor required, spent only when the erasure is about to run.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: stepUpMintSchema } },
      },
      responses: {
        "200": {
          description: "Factor re-proved — elevation issued.",
          content: {
            "application/json": {
              schema: dataEnvelope(stepUpMintResponse, "StepUpMintEnvelope"),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/reproof": {
    post: {
      tags: ["Auth"],
      summary: "Re-prove a credential on a browser session (cookie only)",
      description:
        "Stamps the calling browser session as recently re-proved, so for the next five minutes it may run the actions that ask for a fresh proof: GET /api/export/full-backup, POST /api/export/encrypted, POST /api/share-links, POST /api/mcp/tokens, POST /api/tokens/measurements, POST /api/tokens/workouts, POST /api/tokens/documents, POST /api/tokens/environment-home, and the admin backup download, upload and restore, the admin data wipe and the admin password reset. Those answer 401 `auth.reproof.required` with `meta.methods` (the proofs this account can give) when the session signed in or re-proved more than five minutes ago. A `totp`, `webauthn` or `passkey` proof here also clears the routes that ask for a fresh second factor (the managed-profile acts, the second-factor and passkey changes, the password change, account deletion, the data wipe and key rotation): on a browser session those answer 401 `auth.stepup.required` with `meta.methods` naming the possession proofs the account holds, and the web re-proves here and retries.\n\n" +
        'The body takes the same shapes as POST /api/auth/step-up. On an account with a second factor only `totp`, `webauthn` (a security key) or `passkey` are accepted, because a password has never stood in for the second factor; on one without, `password` or `passkey`. An account without a second factor whose identity is linked to the configured identity provider is also offered `oidc` in `meta.methods`; that proof is not posted here but given by the browser round trip GET /api/auth/oidc/reproof, which stamps the session exactly as a password proof does. A method the account cannot use here is refused with 422 `auth.reproof.too_weak` and `meta.methods`, before any guess is spent. A second-factor or passkey proof also refreshes the session\'s second-factor stamp, exactly as signing in again would. Assertions begin at POST /api/auth/passkey/register-options with `{ method: "passkey" | "webauthn" }`.\n\n' +
        "Proofs draw on the account's shared re-proof budget (five per fifteen minutes, 429 once spent). A proof that does not verify is 401 `auth.reproof.failed` and is audited. Bearer callers use POST /api/auth/step-up instead.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: stepUpMintSchema } },
      },
      responses: {
        "200": {
          description: "Proof accepted; the session is stamped.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z
                  .object({
                    method: z.enum(["password", "totp", "webauthn", "passkey"]),
                    verifiedAt: isoDateTime({ offset: false }),
                  })
                  .meta({ id: "ReproofResponse" }),
                "ReproofEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    get: {
      tags: ["Auth"],
      summary: "Ask whether this browser session's proof is recent",
      description:
        "The question the gated routes ask, without acting: 200 `{ recent: true }` when the session signed in or re-proved within five minutes (a second factor on an account that has one), otherwise 401 `auth.reproof.required` with `meta.methods`. Lets a client re-prove before sending a large upload rather than after it was refused.",
      responses: {
        "200": {
          description: "The session's proof is recent.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z
                  .object({ recent: z.literal(true) })
                  .meta({ id: "ReproofStatus" }),
                "ReproofStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/me/mfa/totp/setup": {
    post: {
      tags: ["Auth"],
      summary: "Begin TOTP enrollment (cookie session or step-up elevation)",
      description:
        "Generates and stores a pending (encrypted) TOTP secret and returns the otpauth URI + Base32 secret. MFA is not active until /confirm, and a pending secret is not a factor anywhere: a code from it is refused by every route that verifies one." +
        MFA_MANAGEMENT_AUTH_NOTE +
        ENROLLMENT_PROOF_NOTE,
      requestBody: {
        required: false,
        content: { "application/json": { schema: stepUpMintSchema } },
      },
      responses: {
        "200": {
          description: "Pending secret created.",
          content: {
            "application/json": {
              schema: dataEnvelope(totpSetupResponse, "TotpSetupEnvelope"),
            },
          },
        },
        "409": {
          description: "A second factor is already active on this account.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        ...enrollmentProofResponses,
      },
    },
  },
  "/api/auth/me/mfa/totp/confirm": {
    post: {
      tags: ["Auth"],
      summary: "Confirm TOTP enrollment (cookie session or step-up elevation)",
      description:
        "Verifies a code against the pending secret, activates the factor, and returns the one-time recovery codes." +
        MFA_MANAGEMENT_AUTH_NOTE,
      requestBody: {
        required: true,
        content: { "application/json": { schema: totpConfirmSchema } },
      },
      responses: {
        "200": {
          description: "Factor activated — recovery codes returned once.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                recoveryCodesResponse,
                "TotpConfirmEnvelope",
              ),
            },
          },
        },
        "409": {
          description:
            "A second factor is already active, or enrollment was never started (no pending secret to confirm).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "400": {
          description: "The body is not parseable JSON. Nothing changed.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/auth/me/mfa/disable": {
    post: {
      tags: ["Auth"],
      summary: "Disable the second factor (step-up gated)",
      description:
        "Requires a fresh second-factor step-up AND a current TOTP or recovery code. Clears the secret and deletes recovery codes." +
        MFA_MANAGEMENT_AUTH_NOTE,
      requestBody: {
        required: true,
        content: { "application/json": { schema: mfaDisableSchema } },
      },
      responses: {
        "200": {
          description: "Factor disabled.",
          content: {
            "application/json": {
              schema: dataEnvelope(mfaToggleResponse, "MfaDisableEnvelope"),
            },
          },
        },
        ...stdResponses,
        "400": {
          description: "The body is not parseable JSON. Nothing changed.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/auth/me/mfa/recovery-codes/regenerate": {
    post: {
      tags: ["Auth"],
      summary: "Regenerate recovery codes (step-up gated)",
      description:
        "Invalidates the entire prior recovery-code set and returns a fresh batch once. Step-up gated." +
        MFA_MANAGEMENT_AUTH_NOTE,
      responses: {
        "200": {
          description: "Fresh recovery codes issued.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                recoveryCodesResponse,
                "MfaRecoveryRegenEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
        "409": {
          description:
            "No TOTP factor is active, so there are no recovery codes to replace.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/auth/me/mfa": {
    get: {
      tags: ["Auth"],
      summary: "Second-factor status (cookie session or Bearer token)",
      description:
        "Whether TOTP is active, how many recovery codes remain, and the registered WebAuthn security keys. Metadata only — no secret, no code, no public key, no credential id. Plain authentication (cookie session or cookie-equivalent token); unlike every mutation on this surface it needs no step-up elevation, because the payload carries no credential material.",
      responses: {
        "200": {
          description: "Second-factor status.",
          content: {
            "application/json": {
              schema: dataEnvelope(mfaStatusResponse, "MfaStatusEnvelope"),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/me/sso-second-factor": {
    put: {
      tags: ["Auth"],
      summary: "Choose whether SSO sign-in asks for the own second factor",
      description:
        "`PROVIDER` stops asking for the account's own authenticator app or security key after a single sign-on sign-in in the browser; `APP` asks again. A native SSO sign-in always asks for the factor. The factor stays enrolled: password sign-ins and every step-up still ask for it, and an MFA policy covering the account overrides the choice. Cookie session only, with a second factor proved within the last five minutes (401 `auth.stepup.required` otherwise); a Bearer token is refused. `PROVIDER` is refused with 409 `auth.sso_factor.unavailable` when the choice is not open to the account. Each change writes an `auth.mfa.sso_choice.app` or `auth.mfa.sso_choice.provider` audit row.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: ssoSecondFactorSchema } },
      },
      responses: {
        "200": {
          description: "Choice stored.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                ssoSecondFactorResponse,
                "SsoSecondFactorEnvelope",
              ),
            },
          },
        },
        "409": {
          description:
            "`auth.sso_factor.unavailable`: the choice is not open to this account.",
        },
        ...stdResponses,
        ...notFoundResponse("Account"),
      },
    },
  },
  "/api/auth/me/mfa/webauthn/register/options": {
    post: {
      tags: ["Auth"],
      summary: "Begin registering a security key as a second factor",
      description:
        "Returns SimpleWebAuthn creation options + a challenge id." +
        MFA_MANAGEMENT_AUTH_NOTE +
        ENROLLMENT_PROOF_NOTE,
      requestBody: {
        required: false,
        content: { "application/json": { schema: stepUpMintSchema } },
      },
      responses: {
        "200": {
          description: "Registration options issued.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                webauthnOptionsResponse,
                "MfaWebauthnRegisterOptionsEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
        ...enrollmentProofResponses,
      },
    },
  },
  "/api/auth/me/mfa/webauthn/register/verify": {
    post: {
      tags: ["Auth"],
      summary: "Finish registering a security key as a second factor",
      description:
        "Verifies the attestation against the user-bound challenge and stores the credential in the second-factor store (separate from primary passkeys)." +
        MFA_MANAGEMENT_AUTH_NOTE,
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: mfaWebauthnRegisterVerifySchema },
        },
      },
      responses: {
        "200": {
          description: "Security key registered.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                webauthnCredentialInfo,
                "MfaWebauthnRegisterVerifyEnvelope",
              ),
            },
          },
        },
        "400": {
          description: "Security key verification failed (bad attestation).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/me/mfa/webauthn/{id}": {
    patch: {
      tags: ["Auth"],
      summary: "Rename a registered security key",
      description:
        "Rename a registered second-factor security key." +
        MFA_MANAGEMENT_AUTH_NOTE,
      requestParams: { path: z.object({ id: z.string() }) },
      requestBody: {
        required: true,
        content: { "application/json": { schema: mfaWebauthnRenameSchema } },
      },
      responses: {
        "200": {
          description: "Security key renamed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                webauthnCredentialInfo,
                "MfaWebauthnRenameEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "No such security key for this account.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Auth"],
      summary: "Remove a registered security key (step-up gated)",
      description:
        "Requires a fresh second-factor step-up." + MFA_MANAGEMENT_AUTH_NOTE,
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        "200": {
          description: "Security key removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                successFlagResponse,
                "MfaWebauthnRemoveEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "No such security key for this account.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/mfa/webauthn/verify/options": {
    post: {
      security: [],
      tags: ["Auth"],
      summary: "Begin a mid-login security-key assertion",
      description:
        "Presents the login `mfaTicket` and returns assertion options scoped to the password-identified user's registered security keys. Anonymous surface; rate-limited.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: mfaWebauthnLoginOptionsSchema },
        },
      },
      responses: {
        "200": {
          description: "Assertion options issued.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                webauthnOptionsResponse,
                "MfaWebauthnLoginOptionsEnvelope",
              ),
            },
          },
        },
        "409": {
          description:
            "No security key is registered on the account — fall back to the TOTP / recovery-code challenge.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/mfa/webauthn/verify": {
    post: {
      security: [],
      tags: ["Auth"],
      summary: "Complete a security-key second-factor login challenge",
      description:
        "Presents the login `mfaTicket` plus the assertion. On success returns the SAME token bundle / session the password path issues, with the session marked second-factor-verified. The ticket is single-use; failures are throttled and the ticket is burned at the attempt cap. After a single sign-on with the account's own factor, a browser response may carry `meta.ssoFactorChoice: true`: the page then asks once whether the identity provider already asks for a second step (PUT /api/auth/me/sso-second-factor). A token transport never carries it.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: mfaWebauthnLoginVerifySchema },
        },
      },
      responses: {
        "409": insecureTransportResponse,
        "200": {
          description:
            "Second factor verified — session + optional bearer issued.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                accessRefreshBundle,
                "MfaWebauthnVerifyResponse",
              ),
            },
          },
        },
        ...signInRefused,
        ...stdResponses,
      },
    },
  },
  "/api/auth/passkey/login-verify": {
    post: {
      // No credential: this operation is reachable before one exists.
      // The document-level default offers the Bearer token and the session
      // cookie as alternatives; an empty array is how OpenAPI says neither
      // is required. The list of paths allowed to say it lives in
      // `openapi-security-declaration-guard.test.ts`.
      security: [],
      tags: ["Auth"],
      summary: "Passkey assertion verification",
      requestBody: {
        required: true,
        content: { "application/json": { schema: passkeyLoginVerifyRequest } },
      },
      responses: {
        "200": {
          description: "Assertion verified — session + optional bearer issued.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                accessRefreshBundle,
                "PasskeyLoginVerifyResponse",
              ),
            },
          },
        },
        "403": {
          description:
            "Passkey login is disabled — the operator runs `OIDC_ONLY=true`. `meta.errorCode` = `oidc_only`. Also `auth.account.deletion_pending`, after the passkey was proved: the account is pending deletion and locked, `meta.purgeAt` is when it is erased.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "404": {
          description:
            "`meta.errorCode` = `passkey.unknown` (v1.42.0): no passkey with this credential id is registered on this server — it was removed here, or belongs to another server. Tell the person to sign in another way. Without a code: the assertion resolved to a user row that no longer exists.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "401": {
          description:
            "The sign-in did not prove anything (v1.42.0 codes; before, the first case answered 500). `meta.errorCode` = `passkey.challenge.expired` when the challenge is gone — it expired after five minutes, was already used, or was begun for a different account — so start a new sign-in; `passkey.verification.failed` when the assertion was checked and refused (signature, origin, relying-party id or challenge mismatch).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "422": {
          description:
            "`challengeId` or `credential` is missing, or (`meta.errorCode` = `passkey.response.invalid`, v1.42.0) `credential` is not a WebAuthn authentication response.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/auth/refresh": {
    post: {
      security: [],
      tags: ["Auth"],
      summary: "Rotate refresh token (one-time use)",
      description:
        "Reuse of a consumed refresh token revokes every refresh token still active for the originating device (per-device blast radius from v1.4.23). Legacy tokens issued before v1.4.23 with a null deviceId fall back to revoke-all-for-user.\n\n" +
        "On a 401, `meta.errorCode` is a stable machine code so the client can branch terminal re-auth from a transient blip without parsing the prose `error`: `auth.refresh.reuse` (a consumed token was replayed — device family revoked, re-pair required), `auth.refresh.revoked` (family revoked out-of-band — re-pair required), `auth.refresh.invalid` (not found / expired — drop the token and re-authenticate).\n\n" +
        "`meta.reason` beside the code (v1.51.0) says why the sign-in is over. `expired`: the token only ran out; it was never exchanged and never revoked. `ended`: it was revoked, or presented after it had been exchanged; this wins over `expired`, so an exchanged token that has run out since is `ended`. `unknown`: no such token, or one that belongs to another device; the answer does not say which, nor whether an account exists or was erased. An expired token is kept for 30 days and answers `unknown` after that. Treat a missing or unlisted value as `unknown`.\n\n" +
        "A 409 with `meta.errorCode` = `auth.refresh.superseded` (v1.49.0) answers the loser of two concurrent refreshes with the same token: the other request rotated it, nothing is revoked, and its pair is live. Not terminal: read the credentials the winning request stored and continue. Do not present this refresh token again, since that is a replay and revokes the device family. Before v1.49.0 this case answered 401 `auth.refresh.reuse`.\n\n" +
        "A second-factor policy does not refuse a refresh: a sign-in made before the account's due date keeps refreshing, and `/api/auth/me` `mfaEnrollment` carries the state and the date.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: refreshRequest } },
      },
      responses: {
        "200": {
          description:
            "Rotation succeeded — new pair issued. When the request carried `revoke: true` the body is `{ revoked }` instead: the token family is invalidated and no new pair is minted.",
          content: {
            "application/json": {
              schema: z.union([
                dataEnvelope(accessRefreshBundle, "RefreshResponse"),
                dataEnvelope(
                  z.object({ revoked: z.boolean() }),
                  "RefreshRevokeResponse",
                ),
              ]),
            },
          },
        },
        ...stdResponses,
        "401": {
          description:
            "The refresh token was refused and the sign-in is over. `meta.errorCode` = `auth.refresh.reuse`, `auth.refresh.revoked` or `auth.refresh.invalid`; `meta.reason` = `expired`, `ended` or `unknown`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "`meta.errorCode` = `auth.refresh.superseded`: a concurrent refresh with the same token won. Nothing is revoked; read the newest stored credentials and do not retry with this token.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/auth/passkeys": {
    get: {
      tags: ["Auth"],
      summary: "List the caller's registered passkeys",
      description:
        "The passkeys registered for primary sign-in, newest first. Distinct from the second-factor security keys in `GET /api/auth/2fa/status` (`webauthn`) — a passkey replaces the password, a security key is asserted after one. `lastUsedAt` is stamped on every verified assertion and is null only for a passkey that has never signed in.",
      responses: {
        "200": {
          description: "The caller's passkeys, newest first.",
          content: {
            "application/json": {
              schema: dataEnvelope(passkeyListResponse, "PasskeyListEnvelope"),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/me/sessions": {
    get: {
      tags: ["Auth"],
      summary: "List active web sessions",
      description:
        "v1.23 — the user-facing active-session list (issue #64). One row per browser login with a coarse device label, masked IP, resolved location, sliding last-active time, and the current-session marker. Distinct from /api/auth/me/devices (notification devices).",
      responses: {
        "200": {
          description: "Active sessions for the caller.",
          content: {
            "application/json": {
              schema: dataEnvelope(sessionListResponse, "SessionListEnvelope"),
            },
          },
        },
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Auth"],
      summary: "Sign out everywhere else",
      description:
        "Ends every credential except the caller's own: every OTHER web session, every other device login (refresh token and its paired access token), every trusted device and step-up elevation, every connected AI assistant (the OAuth connection, so it cannot mint a new access token), every programmatic token (connector, measurement and document tokens), and every clinician share link. Share links are revoked by default because a link made by whoever held a lost session or device would otherwise keep opening the record; send `keepShareLinks=1` to keep them. Record-sharing invitations this account offered that nobody has accepted yet are withdrawn too, because an invitation sent from a stolen session would otherwise wait for the thief's own account. Accepted grants are not ended: the response lists them as `grantsKept` so the client can show who can still read the record and offer to end each one. A Bearer caller keeps its own device login.",
      requestParams: {
        query: z.object({
          keepShareLinks: z.enum(["1"]).optional().meta({
            description:
              "`1` keeps the clinician share links. Anything else, or nothing, revokes them.",
          }),
        }),
      },
      responses: {
        "200": {
          description: "Other sessions revoked.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                signOutEverywhereResponse,
                "SignOutEverywhereEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/me/sessions/{id}": {
    delete: {
      tags: ["Auth"],
      summary: "Revoke a single web session",
      description:
        "v1.23 — revokes one session by id, scoped to the authenticated user (a foreign id returns 404, never another user's row).",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        "200": {
          description: "Session revoked.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ revoked: z.boolean() }),
                "SessionRevokeEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Session not found or not owned by the caller.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/me/trusted-devices": {
    get: {
      tags: ["Auth"],
      summary: "List trusted devices",
      description:
        "v1.23 — the 'remember this device' list. A trusted device skips the second factor for 30 days (the password is still required). Returns only an IP-free device label + lifecycle timestamps, never the token.",
      responses: {
        "200": {
          description: "Trusted devices for the caller.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                trustedDeviceListResponse,
                "TrustedDeviceListEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Auth"],
      summary: "Forget every trusted device",
      description:
        "v1.23 — revokes all trusted devices for the caller and clears the caller's own trusted-device cookie.",
      responses: {
        "200": {
          description: "All trusted devices revoked.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ revoked: z.number().int() }),
                "TrustedDeviceRevokeAllEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/me/trusted-devices/{id}": {
    delete: {
      tags: ["Auth"],
      summary: "Revoke a single trusted device",
      description:
        "v1.23 — revokes one trusted device by id, scoped to the authenticated user (a foreign id returns 404).",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        "200": {
          description: "Trusted device revoked.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ revoked: z.boolean() }),
                "TrustedDeviceRevokeEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Trusted device not found or not owned by the caller.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/me/security-activity": {
    get: {
      tags: ["Auth"],
      summary: "List recent account-security activity",
      description:
        "v1.23 — the SHARED security-activity feed: the caller's recent auth + export + deletion audit events with timestamp, resolved location, and a host-masked IP. `limit` is 1-100 (default 50); a value outside that is a 422 naming it. Reuses the AuditLog store; no event detail bodies are surfaced.",
      requestParams: {
        query: z.object({
          limit: z.coerce
            .number()
            .int()
            .min(1)
            .max(100)
            .optional()
            .describe(
              "Page size, 1-100; defaults to 50. Out of range is a 422.",
            ),
        }),
      },
      responses: {
        "200": {
          description: "Recent security events for the caller.",
          content: {
            "application/json": {
              schema: listEnvelope(
                securityActivityResponse,
                "SecurityActivityEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  // ── Appended: routes the iOS client calls that the registry never carried.
  "/api/auth/logout": {
    post: {
      tags: ["Auth"],
      summary: "End the calling session, and the calling token with it",
      description:
        "Clears the browser session cookie. When the request ALSO carries `Authorization: Bearer hlk_…` it revokes that access token and the refresh sibling paired with it, so a native client signs out in one call rather than through the refresh endpoint's `revoke: true` arm.\n\n" +
        "Since v1.49.0 a native sign-out also ends the device's pushes: once the device (the `X-Device-Id` it signed in with) has no live sign-in of the account left, its APNs token, push key, relay consent and binding (unbound at the relay) and Live Activity state are dropped, so none of the account's reminders or confirmations reach it. The device row and its delivery choice stay; the next sign-in's `POST /api/devices` registers the push credentials again. The same holds for every other way a sign-in ends: the refresh endpoint's `revoke: true`, reuse detection, sign out everywhere, a password change, and a sign-in that expired (swept nightly).\n\n" +
        "Takes no body and needs no credential: an unauthenticated call answers 200 exactly like an authenticated one. Whether the Bearer revocation actually found a row is recorded server-side and is deliberately absent from the response — a caller that could read it would learn whether a token it presented was live.",
      responses: {
        "200": {
          description:
            "Sign-out performed as far as the presented credentials allowed.",
          content: {
            "application/json": {
              schema: dataEnvelope(logoutResponse, "LogoutEnvelope"),
            },
          },
        },
      },
    },
  },
  "/api/auth/oidc/status": {
    get: {
      // No credential: this operation is reachable before one exists.
      // The document-level default offers the Bearer token and the session
      // cookie as alternatives; an empty array is how OpenAPI says neither
      // is required. The list of paths allowed to say it lives in
      // `openapi-security-declaration-guard.test.ts`.
      security: [],
      tags: ["Auth"],
      summary: "Whether SSO is configured, and whether it is the only way in",
      description:
        "Public and pre-session: the login surface reads it to decide whether to render the SSO button and whether to hide the password / passkey controls. Pure environment reads, no database, so it has no failure mode — it answers 200 on every call.",
      responses: {
        "200": {
          description: "The SSO posture of this instance.",
          content: {
            "application/json": {
              schema: dataEnvelope(oidcStatusResponse, "OidcStatusEnvelope"),
            },
          },
        },
      },
    },
  },
  "/api/auth/registration-status": {
    get: {
      // No credential: this operation is reachable before one exists.
      // The document-level default offers the Bearer token and the session
      // cookie as alternatives; an empty array is how OpenAPI says neither
      // is required. The list of paths allowed to say it lives in
      // `openapi-security-declaration-guard.test.ts`.
      security: [],
      tags: ["Auth"],
      summary: "Whether self-registration is open",
      description:
        "Public and pre-session: the sign-up surface reads it before offering a registration form. Fails CLOSED — when the settings read throws, the response is a well-formed 200 carrying `registrationEnabled: false` rather than an error, so a client cannot tell a genuinely closed instance from a database blip and must treat both as closed.",
      responses: {
        "200": {
          description:
            "Registration posture. Also the shape returned when the settings read failed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                registrationStatusResponse,
                "RegistrationStatusEnvelope",
              ),
            },
          },
        },
      },
    },
  },
  "/api/auth/passkey/login-options": {
    post: {
      // No credential: this operation is reachable before one exists.
      // The document-level default offers the Bearer token and the session
      // cookie as alternatives; an empty array is how OpenAPI says neither
      // is required. The list of paths allowed to say it lives in
      // `openapi-security-declaration-guard.test.ts`.
      security: [],
      tags: ["Auth"],
      summary: "Begin a passkey sign-in (discoverable credentials)",
      description:
        "Returns SimpleWebAuthn assertion options plus a server-issued challenge id to present at POST /api/auth/passkey/login-verify. Anonymous, takes no body (the web client may send an optional `clientTransport`), and scopes the assertion to no account — the options carry no `allowCredentials`, so the authenticator picks the credential and the endpoint is not an account-existence oracle. Rate-limited 10 / 15 min through the anonymous auth-surface bucket, which collapses every caller into one bucket if the proxy trust chain is misconfigured rather than falling open.",
      requestBody: {
        required: false,
        content: {
          "application/json": { schema: passkeyLoginOptionsSchema },
        },
      },
      responses: {
        "409": insecureTransportResponse,
        "200": {
          description: "Assertion options issued.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                webauthnOptionsResponse,
                "PasskeyLoginOptionsEnvelope",
              ),
            },
          },
        },
        "403": {
          description:
            "Passkey login is disabled — the operator runs `OIDC_ONLY=true`. `meta.errorCode` = `oidc_only`. Checked BEFORE the rate limit, so an instance in this mode answers 403 rather than 429 however hard it is polled.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": stdResponses["429"],
      },
    },
  },
  "/api/auth/passkeys/{id}": {
    patch: {
      tags: ["Auth"],
      summary: "Rename a registered passkey",
      description:
        "Relabels one primary sign-in credential, scoped to the authenticated user. Returns the full passkey row, so the client can replace its list entry rather than re-read.\n\n" +
        "The name is trimmed before validation and must be 1 to 64 characters once trimmed. A rejected name earns the standard multi-issue 422, so a form can put the reason beside the field rather than showing a bare “invalid request”.",
      requestParams: { path: z.object({ id: z.string() }) },
      requestBody: {
        required: true,
        content: { "application/json": { schema: passkeyRenameSchema } },
      },
      responses: {
        "200": {
          description: "Passkey renamed.",
          content: {
            "application/json": {
              schema: dataEnvelope(passkeyInfo, "PasskeyRenameEnvelope"),
            },
          },
        },
        "404": {
          description: "No such passkey for this account.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Auth"],
      summary: "Remove a registered passkey",
      description:
        "Deletes one primary sign-in credential, scoped to the authenticated user. Refuses to remove the LAST one when the account has no password — an account must keep at least one way in.\n\n" +
        "Step-up gated, on the same mechanism and at the same strength as removing a second-factor security key (DELETE /api/auth/me/mfa/webauthn/{id}). The caller must present a fresh possession proof: on the cookie path a session that completed one within the last five minutes, on Bearer an `X-Step-Up` elevation minted at POST /api/auth/step-up against a re-proved factor. A password-proved elevation is NOT enough.\n\n" +
        'A PASSKEY IS SUCH A PROOF here, unlike on the second-factor routes. An account whose only credential is a passkey can satisfy this gate: a passkey login stamps the session, and POST /api/auth/step-up accepts `method: "passkey"` against the account\'s primary passkeys. So its refusal is `meta.errorCode: auth.stepup.required` — re-prove and retry — and not the dead-end `auth.stepup.mfa_not_enrolled`, which is reserved for an account holding no credential this gate could ever accept.\n\n' +
        "The elevation is spent only when the deletion is about to happen. A 404 for an unknown id, or the last-credential refusal, leaves it unconsumed and reusable.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        "200": {
          description: "Passkey removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                successFlagResponse,
                "PasskeyRemoveEnvelope",
              ),
            },
          },
        },
        "400": {
          description:
            "This is the account's only passkey and it has no password — at least one authentication method must remain. Set a password, or register a second passkey, before retrying.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "404": {
          description: "No such passkey for this account.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        // After `stdResponses`, or the generic 401 there overwrites this one
        // and the step-up contract disappears from the published operation.
        "401": {
          description:
            "Not authenticated, or the request carried no fresh possession proof (`meta.errorCode` = `auth.stepup.required`). Re-prove and retry — on a native client by minting an elevation at POST /api/auth/step-up, on the web by signing in again, which is what stamps the session. `auth.stepup.mfa_not_enrolled` is the other arm and means the account holds no credential this gate can accept, so retrying will not help. Nothing was removed either way.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/tokens": {
    get: {
      tags: ["Auth"],
      summary: "List the caller's API tokens",
      description:
        "Every `ApiToken` row belonging to the caller, newest first, revoked ones included — presence in this list is not validity, `revoked` is. The hash is never returned and there is no path that re-reveals a token's plaintext.\n\n" +
        "Three things the name understates. The list is not limited to tokens a person minted from the settings surface: a native login mints a wildcard access token as an `ApiToken` row, so a signed-in phone shows up here too. There is no GENERIC mint any more — the POST at this exact path issued `[\"medication:ingest\"]` and was removed, because that scope reached no ingest route while the pre-fail-closed default let it reach everything else. The credentials that work are minted where they are scoped: the per-medication API-endpoint toggle, `POST /api/mcp/tokens` for a connector, the sibling `POST /api/tokens/measurements` for third-party measurement ingest, `POST /api/tokens/workouts` for workout ingest from a bridge, `POST /api/tokens/documents` for document upload from another system, and `POST /api/tokens/environment-home` for switching the active home from an automation. Neither this read nor the revoke is gated on the operator's instance-wide API switch: that switch governs the surfaces a token is for, not a token's ability to authenticate, so tokens stay live while it is off and their owner has to be able to see and end them.",
      responses: {
        "200": {
          description: "The caller's tokens, newest first.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                apiTokenListResponse,
                "ApiTokenListEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/tokens/measurements": {
    get: {
      tags: ["Auth"],
      summary: "Readings no measurement token reaches",
      description:
        "Counts the caller's live EXTERNAL readings that are linked to no token. Readings are linked to the token that sent them since v1.46; older ones were linked by a one-time pass only when the account held exactly one measurement token, so the rest belong to none and no token's Apple Health setting reaches them. Cookie session only.",
      responses: {
        "200": {
          description: "The count.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                measurementTokenSummaryResponse,
                "MeasurementTokenSummaryEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    post: {
      tags: ["Auth"],
      summary: "Mint a measurement-ingest token",
      description:
        "Mints a Bearer scoped to exactly `measurements:write` and audits the mint. THE RESPONSE CARRIES THE RAW TOKEN — the only place it ever exists; it is stored as an HMAC and no path re-reveals it.\n\n" +
        "**What it can do.** `POST /api/measurements` and `POST /api/measurements/batch`, on its owner's own record, `POST /api/custom-metrics/{id}/entries` for a custom metric its owner already created (it cannot list, create, edit or delete metrics, so the id comes from the metric's page in the app), and `POST /api/nutrients/batch` for daily nutrient totals (energy, macronutrients, alcohol, vitamins, minerals, water, caffeine) while the owner has the nutrients module on; the day totals it posts are stored as source `EXTERNAL`, apart from the phone's Apple Health totals, and a re-post replaces the day. Measurement rows it writes carry `source: EXTERNAL`, resolved from the credential rather than taken from the body, so a reading pushed by a bridge stays distinguishable from one typed in by hand and can be picked out with the source filter. A body naming ANY source is refused 422 rather than relabelled — honouring it would defeat the label, overriding it silently would hand the caller rows it did not ask for. `APPLE_HEALTH` is the one that would do real damage: it is half a dedup key the phone also writes into, it participates in the cross-source merge, and it is what decides the Apple Health card may claim a sync happened. For the same reason a write through this credential does not move the native client's sync checkpoint. The rows stay editable by their owner, unlike a connected provider's — the hardware behind the token is the user's own.\n\n" +
        "**What it cannot do.** Everything else, including the measurement reads on the same paths, the custom-metric list and value reads, the edit and delete legs, and the export — a scope grants what it names and nothing adjacent. It cannot be pointed at a shared record: a request carrying the account selector is refused 403 before any grant is read, whatever grants its holder actually has. And it cannot mint another token, this endpoint included.\n\n" +
        "Minting requires a COOKIE SESSION with a fresh proof: a sign-in or `POST /api/auth/reproof` within the last five minutes (with a second factor, on an account that has one), otherwise 401 `auth.reproof.required` with `meta.methods`. No Bearer credential reaches this endpoint at any scope, wildcard included — not because a wildcard lacks the reach, but because of the lifetimes involved: a native access token lives a day and what it could mint here lives a year, so admitting one would let a short-lived compromise leave behind a credential that outlives revoking it. Gated by the operator's instance-wide API switch. Body capped at 16 KiB; 10 mints per user per minute, and at most 10 live tokens held at once. Tokens appear in `GET /api/tokens` and are revoked at `DELETE /api/tokens/{id}` like any other — revoking frees a slot against the ceiling.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: createMeasurementTokenRequest },
        },
      },
      responses: {
        "201": {
          description:
            "Token minted. The `token` field is the only copy of the secret.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                createMeasurementTokenResponse,
                "CreateMeasurementTokenEnvelope",
              ),
            },
          },
        },
        "400": {
          description: "Body is not parseable JSON.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "403": {
          description:
            "The operator has switched the API off instance-wide (`AppSettings.apiGlobal`). Nothing was minted. A Bearer caller does not reach this arm — it is refused 401 before the switch is read.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 16 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description: "Content-Type is not `application/json`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        // After the spread, not before: `stdResponses` carries its own 422 and
        // 429, and a key placed ahead of it is silently overwritten by the
        // generic wording. Same ordering as the MCP mint next door.
        ...stdResponses,
        "422": {
          description:
            "Validation failed. The envelope carries every offending issue, not just the first.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 10 mints from this account in a minute. Nothing was minted.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The account already holds 10 live measurement tokens (`meta.errorCode` = `tokens.measurements.ceiling_reached`). Nothing was minted. Distinct from the 429 above: that one is a rate and clears by waiting, this one is a conflict with the account's current state and clears by revoking a token at `DELETE /api/tokens/{id}`. Only LIVE tokens count — revoked and expired rows do not occupy a slot — and only those carrying `measurements:write`, so the wildcard tokens a sign-in mints never consume the budget.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/tokens/workouts": {
    post: {
      tags: ["Auth"],
      summary: "Mint a workout-ingest token",
      description:
        "Mints a Bearer scoped to exactly `workouts:write` and audits the mint. THE RESPONSE CARRIES THE RAW TOKEN, once; it is stored as an HMAC and no path re-reveals it.\n\n" +
        "**What it can do.** `POST /api/workouts/batch`, on its owner's own record, and nothing else. It is the door a workout bridge pushes through: a watch vendor's sync relayed by a small service, or a script replaying an exported history. Workouts it writes carry `source: EXTERNAL`, resolved from the credential rather than taken from the body, and a batch in which any entry names a source is refused 422 (`workout.batch.source_not_permitted`) rather than relabelled. `EXTERNAL` is on no default source ladder, so when the phone also recorded the same session the phone's copy is the one the workout list shows.\n\n" +
        "**What it cannot do.** List or read a workout, reach the measurement or document ingest routes, act on a shared record, or mint another token. It is a separate scope from `measurements:write` on purpose: a token already handed to a scale does not start accepting workouts, and a `measurements:write` token is refused 403 on the workout batch. Every other route names no scope and refuses it 403.\n\n" +
        "Minting requires a COOKIE SESSION with a fresh proof, as for the measurement mint, for the reason it gives: a day-lived native access token must not be able to leave behind a year-lived credential. Gated by the operator's instance-wide API switch. Body capped at 16 KiB; 10 mints per user per minute, and at most 10 live workout tokens held at once. Tokens appear in `GET /api/tokens` and are revoked at `DELETE /api/tokens/{id}`.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: createWorkoutTokenRequest },
        },
      },
      responses: {
        "201": {
          description:
            "Token minted. The `token` field is the only copy of the secret.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                createWorkoutTokenResponse,
                "CreateWorkoutTokenEnvelope",
              ),
            },
          },
        },
        "400": {
          description: "Body is not parseable JSON.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "403": {
          description:
            "The operator has switched the API off instance-wide. Nothing was minted. A Bearer caller is refused 401 before the switch is read.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 16 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description: "Content-Type is not `application/json`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Validation failed. The envelope carries every offending issue.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 10 mints from this account in a minute. Nothing was minted.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The account already holds 10 live workout tokens (`meta.errorCode` = `tokens.workouts.ceiling_reached`). Nothing was minted. Revoke one at `DELETE /api/tokens/{id}`; only live tokens carrying `workouts:write` count.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/tokens/environment-home": {
    post: {
      tags: ["Auth"],
      summary: "Mint a home-switch token",
      description:
        "v1.51 — mints a Bearer scoped to exactly `environment:home:activate` and audits the mint. THE RESPONSE CARRIES THE RAW TOKEN, once; it is stored as an HMAC and no path re-reveals it.\n\n" +
        "**What it can do.** `PUT /api/environment/homes/active`, on its owner's own account, and nothing else. It is the door a home automation calls when the person arrives somewhere: switch to a saved home by its id.\n\n" +
        "**What it cannot do.** List the saved homes, read a location, save or remove a home, reach any other route, act on a shared record, or mint another token. Every other route names no scope and refuses it 403.\n\n" +
        "Minting requires a COOKIE SESSION with a fresh proof, as for the measurement mint, for the reason it gives: a day-lived native access token must not be able to leave behind a year-lived credential. Gated by the operator's instance-wide API switch. Body capped at 16 KiB; 10 mints per user per minute, and at most 10 live home-switch tokens held at once. Tokens appear in `GET /api/tokens` and are revoked at `DELETE /api/tokens/{id}`.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: createEnvironmentHomeTokenRequest },
        },
      },
      responses: {
        "201": {
          description:
            "Token minted. The `token` field is the only copy of the secret.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                createEnvironmentHomeTokenResponse,
                "CreateEnvironmentHomeTokenEnvelope",
              ),
            },
          },
        },
        "400": {
          description: "Body is not parseable JSON.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "403": {
          description:
            "The operator has switched the API off instance-wide. Nothing was minted. A Bearer caller is refused 401 before the switch is read.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 16 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description: "Content-Type is not `application/json`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Validation failed. The envelope carries every offending issue.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 10 mints from this account in a minute. Nothing was minted.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The account already holds 10 live home-switch tokens (`meta.errorCode` = `tokens.environment_home.ceiling_reached`). Nothing was minted. Revoke one at `DELETE /api/tokens/{id}`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/tokens/documents": {
    post: {
      tags: ["Auth"],
      summary: "Mint a document-upload token",
      description:
        "Mints a Bearer scoped to exactly `documents:write` and audits the mint. THE RESPONSE CARRIES THE RAW TOKEN, once; it is stored as an HMAC and no path re-reveals it.\n\n" +
        "**What it can do.** `POST /api/documents/inbound` on its owner's own record, and `GET /api/documents/inbound/source`, which answers whether a source key is already held so an importer can skip a download. Nothing else. It is the door another document system pushes through: a Paperless-ngx workflow posting a newly tagged document, or an import script copying an archive. Uploads through it draw on a bucket of their own, keyed on the token (default 120 an hour, operator-tunable via `DOCUMENT_UPLOAD_LIMIT_PER_HOUR`), and get back a receipt (`id`, `duplicate`, and `deleted` when the source key belongs to a document the owner deleted) rather than the stored row.\n\n" +
        "**What it cannot do.** List, read, download, preview, edit, delete or bulk-act on a document, reach the document-AI routes, act on a shared record, or mint another token. Every other route names no scope and refuses it 403.\n\n" +
        "Minting requires a COOKIE SESSION with a fresh proof, as for the measurement mint, for the reason it gives: a day-lived native access token must not be able to leave behind a year-lived credential. Gated by the operator's instance-wide API switch. Body capped at 16 KiB; 10 mints per user per minute, and at most 10 live document tokens held at once. Tokens appear in `GET /api/tokens` and are revoked at `DELETE /api/tokens/{id}`.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: createDocumentTokenRequest },
        },
      },
      responses: {
        "201": {
          description:
            "Token minted. The `token` field is the only copy of the secret.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                createDocumentTokenResponse,
                "CreateDocumentTokenEnvelope",
              ),
            },
          },
        },
        "400": {
          description: "Body is not parseable JSON.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "403": {
          description:
            "The operator has switched the API off instance-wide. Nothing was minted. A Bearer caller is refused 401 before the switch is read.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 16 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description: "Content-Type is not `application/json`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Validation failed. The envelope carries every offending issue.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 10 mints from this account in a minute. Nothing was minted.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The account already holds 10 live document tokens (`meta.errorCode` = `tokens.documents.ceiling_reached`). Nothing was minted. Revoke one at `DELETE /api/tokens/{id}`; only live tokens carrying `documents:write` count.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/tokens/{id}": {
    delete: {
      tags: ["Auth"],
      summary: "Revoke an API token",
      description:
        "Marks one token revoked, scoped to the authenticated user (a foreign id returns 404, never another user's row). The row is kept rather than deleted so it stays visible in the list with `revoked: true`.\n\n" +
        "Nothing exempts the caller's own credential: a Bearer client that revokes the token it is presenting completes the call and is unauthenticated from the next one onwards.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        "200": {
          description: "Token revoked.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ revoked: z.boolean() }),
                "ApiTokenRevokeEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Token not found or not owned by the caller.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    patch: {
      tags: ["Auth"],
      summary: "Change a measurement token's Apple Health setting",
      description:
        "Sets whether the HealthLog app writes the readings this measurement token sent into Apple Health. The readings keep their `EXTERNAL` source and are not rewritten: every measurement row resolves `appleHealthMirror` from the token at read time, and a paired client learns of the change through the `measurementMirror` domain of `GET /api/sync/changes`. Turning it off stops further writes; samples already in Apple Health stay. A revoked token is accepted, since its readings stay in the record. Cookie session only, the caller's own tokens only (another account's answers 404). Audited as `tokens.measurements.mirror.update` when the value changes. 30 changes per account per minute. Not gated on the instance-wide API switch: no credential is created or extended.",
      requestParams: { path: z.object({ id: z.string() }) },
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: updateMeasurementTokenRequest },
        },
      },
      responses: {
        "200": {
          description: "The setting as it now stands.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                updateMeasurementTokenResponse,
                "UpdateMeasurementTokenEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Token not found or not owned by the caller.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Validation failed, or the token is not a measurement token (`meta.errorCode` = `tokens.mirror.not_measurement_token`): a wildcard, connector or other narrow token has no such setting.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  // ── Appended: registration, credential rotation, the OIDC entry point and
  // the Codex device-auth flow.
  "/api/auth/password-strength": {
    post: {
      // No credential: the registration form uses it before one exists.
      security: [],
      tags: ["Auth"],
      summary: "Score a password for the strength meter",
      description: `Anonymous. Runs the same estimator the registration and password routes run on submit and answers its score and untranslated feedback; stores nothing and compares against no account. Scores at most the first ${PASSWORD_STRENGTH_MAX_LENGTH} characters, on submit as here. The account-specific check (the password against the username and e-mail) happens only on submit. Rate-limited to 20 requests a minute per address.`,
      requestBody: {
        required: true,
        content: { "application/json": { schema: passwordStrengthRequest } },
      },
      responses: {
        "200": {
          description: "The estimate.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                passwordStrengthResponse,
                "PasswordStrengthEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/register/setup": {
    post: {
      // No credential: this operation is reachable before one exists.
      security: [],
      tags: ["Auth"],
      summary: "Prove the setup token of an instance without an account",
      description:
        "Anonymous, and only while the instance has no account. A correct token sets a signed, httpOnly cookie for 30 minutes that lets this browser create the first account (the admin) through POST /api/auth/register or a first single sign-on. Rate-limited to 5 attempts per 15 minutes before the token is compared; every attempt is audited.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: setupTokenRequest } },
      },
      responses: {
        "200": {
          description: "The token is right; the proof cookie is set.",
          content: {
            "application/json": {
              schema: dataEnvelope(setupProvenResponse, "SetupProvenEnvelope"),
            },
          },
        },
        "403": {
          description:
            "Not this instance's setup token (`auth.setup.token_invalid`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The instance already has an account (`auth.setup.already_claimed`), or the page's transport cannot keep the proof cookie (`auth.session.insecure_transport`, only with `clientTransport`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/register": {
    post: {
      // No credential: this operation is reachable before one exists.
      // The document-level default offers the Bearer token and the session
      // cookie as alternatives; an empty array is how OpenAPI says neither
      // is required. The list of paths allowed to say it lives in
      // `openapi-security-declaration-guard.test.ts`.
      security: [],
      tags: ["Auth"],
      summary: "Create an account",
      description:
        "Anonymous. Creates the account, issues a browser session cookie, and returns the new account's identity. No token is minted here even for a native caller — an app registers and then signs in through /api/auth/login.\n\n" +
        "Admission has three gates and a bootstrap. `OIDC_ONLY=true` refuses outright. Otherwise the surface is rate-limited to 5 attempts per 15 minutes; on a misconfigured proxy trust chain every anonymous caller collapses into ONE bucket rather than falling open. When the operator has closed self-registration a valid invite token still admits the signup, and a token is consumed whenever one is sent — even under open registration, so the issuer's ledger stays complete. The bootstrap: on an instance with zero users the first account is minted ADMIN, decided under an advisory lock so two racing signups cannot both become one, and only with the instance's setup token (in `setupToken`, or the proof cookie POST /api/auth/register/setup sets).\n\n" +
        "The password is checked for strength against the chosen username and email, and against a breach corpus over k-anonymity. The breach check fails OPEN — an unreachable corpus never blocks a signup. A supplied `timezone` is validated against the runtime IANA list and silently replaced with the operator default when it is not one; it is never a reason to refuse.\n\n" +
        "Existence is not disclosed: a taken email and a taken username return the same 409 with the same prose.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: registerRequest } },
      },
      responses: {
        "201": {
          description: "Account created; the session cookie is set.",
          content: {
            "application/json": {
              schema: dataEnvelope(registeredUserResponse, "RegisterEnvelope"),
            },
          },
        },
        "403": {
          description:
            "Refused before any work. Either the operator runs `OIDC_ONLY=true` (`meta.errorCode` = `oidc_only`), or self-registration is closed and the request carried no invite, or the invite it carried was invalid, expired or exhausted (`auth.register.invite_invalid`), or the instance has no account yet and the request proved no setup token (`auth.register.setup_required`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The email or the username is taken (`auth.register.taken`). Deliberately one message and one code for both, so this is not an account-existence oracle. Also the answer when two concurrent signups race past the pre-check and the database unique index catches the second. `auth.already_authenticated` when the request carries a signed-in session. `auth.session.insecure_transport` when the page's transport cannot keep the session cookie (only with `clientTransport`; no account is created and no invitation is used up).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/password": {
    post: {
      tags: ["Auth"],
      summary: "Change the account password",
      description:
        "A change, not a reset: it is authenticated, and it re-proves the CURRENT password in the body. There is no anonymous forgot-password flow on this surface.\n\n" +
        "For an account with a second factor enrolled it additionally requires a fresh factor proof, which is cookie-only by construction — a Bearer transport carries no `mfaVerifiedAt` and cannot satisfy it at any scope. Accounts with no second factor keep the current-password-only contract on either transport.\n\n" +
        "On success the blast radius is deliberate and wide: every step-up elevation the account holds is revoked, every sign-in is ended (web sessions, device logins and tokens, the caller's own included), and THIS caller is signed back in on the transport it came on: a cookie caller gets a fresh session cookie, a Bearer caller gets a fresh access token (and, for a cookie-less native caller, a fresh refresh token) in the body and no cookie. Other browsers and other devices are signed out. The new password is strength-checked and screened against a breach corpus (fail-open on an unreachable corpus). Rate-limited 5 per 15 minutes per user.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: changePasswordRequest } },
      },
      responses: {
        "200": {
          description:
            "Password rotated. Every other sign-in is gone and this caller holds a new one: a session cookie, or the token fields in the body for a Bearer caller.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                passwordChangedResponse,
                "PasswordChangeEnvelope",
              ),
            },
          },
        },
        "400": {
          description:
            "The account has no password to change — it was provisioned through SSO. There is no set-a-first-password arm on this route.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "401": {
          description:
            "Not authenticated, the current password is wrong, or the account has a second factor and the session carries no proof of it fresh enough (`meta.errorCode` = `auth.stepup.required`). A wrong current password is 401 rather than 422 — it is a failed credential check, not a malformed body.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/auth/profile": {
    put: {
      tags: ["Auth"],
      summary: "Patch the account profile",
      description:
        "Partial and field-by-field: only the keys present in the body are considered, and a key that fails validation is SKIPPED rather than failing its siblings. The response still carries 200 and lists what was dropped in `rejectedFields` — so a client that treats any 200 as a clean save will silently discard the user's correction. Read the key.\n\n" +
        "Two cases do fail the whole request: a body that is not an object at all, and a body in which every supplied field was rejected (`meta.errorCode` = `profile.update.nothingSaved`) — because reporting a partial success that saved nothing would be a lie.\n\n" +
        'The insurance number is validated under the rule of its country (`insuranceNumberCountry`, sent or stored, DE when neither), normalised, and stored encrypted; it is never returned. A number that fails the rule, or a country change the stored number would fail, comes back in `rejectedFields` with code `invalid_kvnr`, `invalid_svnr`, `invalid_ahv`, `invalid_bsn`, `invalid_nir` or `invalid_member_id`. `hasInsuranceNumber` reports presence only. A null or empty string clears a nullable field rather than being refused, so a form that renders “no answer” as `""` does not 422 the whole patch.',
      requestBody: {
        required: true,
        content: { "application/json": { schema: profileUpdateRequest } },
      },
      responses: {
        "200": {
          description:
            "The profile after the patch. A `rejectedFields` key means the save was PARTIAL.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                authProfileUpdateResponse,
                "AuthProfileUpdateEnvelope",
              ),
            },
          },
        },
        "409": {
          description:
            "The requested email belongs to another account (`meta.errorCode` = `profile.update.emailInUse`). Nothing was written.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        ...profileEmailRateLimitResponse,
        "422": {
          description:
            "Either the body was not a usable object (`meta.errorCode` = `profile.update.invalidBody`) or every supplied field was rejected (`profile.update.nothingSaved`). Both carry the per-field issue list. A body where SOME fields validate never reaches this response — it succeeds with `rejectedFields`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/auth/oidc/login": {
    get: {
      // No credential: this operation is reachable before one exists.
      // The document-level default offers the Bearer token and the session
      // cookie as alternatives; an empty array is how OpenAPI says neither
      // is required. The list of paths allowed to say it lives in
      // `openapi-security-declaration-guard.test.ts`.
      security: [],
      tags: ["Auth"],
      summary: "Start an SSO sign-in (browser redirect, or the native leg)",
      description:
        "A full-page navigation, never a fetch: every outcome is a 302 except a malformed `return` (422, see below). Anonymous by definition — it is what authenticates the caller. Rate-limited 10 per 15 minutes on the anonymous auth-surface bucket.\n\n" +
        "**Browser arm.** No parameters, or `next=<path>` to return somewhere specific afterwards (sanitised to an in-app path — an absolute URL is discarded, not honoured). Redirects to the provider's authorization endpoint. Every failure redirects to `/auth/login?error=<reason>`.\n\n" +
        "**Native arm.** The iOS app opens this URL inside an `ASWebAuthenticationSession` with `client=native` and its own PKCE `code_challenge`. The challenge is mandatory on this arm and must be S256, 43–128 characters; `plain` is structurally unsupported because the exchange only ever verifies S256. `next` is ignored and pinned to `/` — a post-login web path means nothing to the app. Every failure redirects to `healthlog://oidc-callback?error=<reason>`, and an error redirect carries no code, no ticket and no session, which is why it is safe that `client` is caller-supplied.\n\n" +
        "**What comes back.** The provider returns to the server's own callback, not to the app. On success the callback redirects to the compiled-in `healthlog://oidc-callback` with a one-time `code=hlh_…`, which the app exchanges at POST /api/auth/oidc/native/token. When the account has a second factor the callback instead returns `mfa_ticket=…`, which the app completes at /api/auth/mfa/verify to obtain the same bundle. The token pair NEVER rides a URL — only the opaque code or ticket does. There is no `redirect_uri` parameter and no allowlist to configure: the scheme is a compile-time constant, so the open-redirect class is removed by construction.\n\n" +
        "**An account that exists but is not linked yet.** When the provider's verified email matches a local account with no SSO identity, nothing is linked and nobody is signed in: the local address was never verified, so matching it proves nothing about who owns the account. The browser arm redirects to `/auth/login?error=oidc_link_required` with a sealed, ten-minute, HttpOnly pending-link cookie; the person then signs in to that account once with its own password (and second factor) or passkey, and that sign-in makes the link. Under `OIDC_ONLY=true` the password sign-in is admitted for exactly the account the pending link names. The native arm redirects to `healthlog://oidc-callback?error=oidc_link_required`; the link is confirmed once on the web, after which the app's SSO sign-in works.\n\n" +
        "**Opt-in https return (`return=https`).** An app build with an associated domain for this instance may add `return=https` to a native start when GET /api/auth/oidc/status announces a non-null `nativeReturnPath`. Every redirect of that sign-in, this route's error redirects and the callback's success, ticket and error redirects alike, then targets `https://<this host>/auth/native-return` instead of `healthlog://oidc-callback`, with exactly the same query parameters. The host is the operator-set `NEXT_PUBLIC_APP_URL`, never the request's own Host, and the choice is sealed in the state cookie with the native flag. Only the one-time code or ticket ever rides that URL; it is still bound to the app's PKCE verifier and single-use. In a browser without the app the page shows a short message, renders nothing from the query and sends no `Referer`. Without `return=https` nothing changes. Any other `return` value, `return=https` on the browser leg, or `return=https` on an instance not served over https answers 422 (the one non-redirect answer of this route) before any state is minted.\n\n" +
        "Two PKCE exchanges run here and must not be confused: the server↔provider verifier the server generates for itself, and the app↔server challenge supplied above. The native flag and the app's challenge travel only inside an AES-256-GCM state cookie, so the callback branches on tamper-authenticated state rather than on anything the provider or a network attacker can flip.",
      requestParams: {
        query: z.object({
          client: z
            .literal("native")
            .optional()
            .describe(
              "Send `native` to start the app leg. Anything else (including absence) is the browser leg.",
            ),
          code_challenge: z
            .string()
            .min(43)
            .max(128)
            .optional()
            .describe(
              "The app's PKCE S256 challenge (RFC 7636). REQUIRED when `client=native`; ignored otherwise.",
            ),
          next: z
            .string()
            .optional()
            .describe(
              "Browser leg only: where to land after login. Sanitised to an in-app path; ignored entirely on the native leg.",
            ),
          intent: z
            .literal("claim")
            .optional()
            .describe(
              "v1.43 — `claim` continues a managed-profile claim started at POST /api/auth/claim/sso; the link and username ride the sealed claim cookie that call set, never this URL. Without a valid cookie for a still-usable link the start redirects to `/auth/claim?error=claim_expired`. Browser leg only: with `client=native` it fails with `oidc_invalid_request`. `next` is ignored.",
            ),
          client_proto: z
            .enum(["http", "https"])
            .optional()
            .describe(
              "Browser leg only: the scheme of the page the SSO button was pressed on. With `http` on a non-loopback `client_host` while the server issues `Secure` session cookies, the start redirects to `/auth/login?error=insecure_transport` instead of the provider, because the session cookie would be dropped on return.",
            ),
          client_host: z
            .string()
            .max(255)
            .optional()
            .describe(
              "Browser leg only: `location.host` of that page, read together with `client_proto`.",
            ),
          return: z
            .literal("https")
            .optional()
            .describe(
              "Native leg only, opt-in: end the sign-in on `https://<this host>/auth/native-return` instead of the custom scheme. Only when GET /api/auth/oidc/status announces `nativeReturnPath`. Any other value answers 422.",
            ),
        }),
      },
      responses: {
        "422": {
          description:
            "`return` is not `https`, or `return=https` came without `client=native` or on an instance not served over https. No state is minted.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "302": {
          description:
            "Always a redirect. To the provider on success. On failure to `/auth/login?error=<reason>` (browser; `/auth/claim?error=<reason>` with `intent=claim`, where `claim_expired` is one more reason) or `healthlog://oidc-callback?error=<reason>` (native), where reason is one of `oidc_disabled`, `oidc_rate_limited`, `oidc_invalid_request`, `oidc_failed`, and on the browser leg `insecure_transport` (see `client_proto`). The provider then returns to the callback (not listed here, because the identity provider drives it rather than a client), which ends the native leg at `healthlog://oidc-callback` with `code=<hlh_…>`, with `mfa_ticket=<ticket>&methods=<list>`, or with `error=<reason>`, where reason is one of `oidc_disabled`, `oidc_rate_limited`, `oidc_denied`, `oidc_no_email`, `oidc_email_unverified`, `oidc_identity_conflict`, `oidc_link_required`, `oidc_registration_disabled`, `oidc_setup_required`, `account_deletion_pending`, `oidc_failed`. `oidc_setup_required` means the instance has no account yet and the browser did not prove the setup token (POST /api/auth/register/setup) before the first single sign-on. `oidc_link_required` means the provider's e-mail matches an existing local account that is not linked yet; the owner links it by signing in once with that account's own password or passkey in a browser. `account_deletion_pending` means the account is locked pending deletion; when the purge date is known it rides beside the reason as `purgeAt=<ISO 8601 instant>` on both legs, and nothing else about the account does. The reasons are this exact snake_case vocabulary on both legs; a client maps a value it does not know to a generic sign-in failure.",
        },
      },
    },
  },
  "/api/auth/passkey/register-options": {
    post: {
      tags: ["Auth"],
      summary: "Begin registering a passkey (existing-factor proof required)",
      description:
        "Cookie-only — a Bearer token cannot enroll a sign-in credential on this surface at any scope. The route has TWO arms and the body decides which.\n\n" +
        '**Re-proof arm.** A body of exactly `{ method: "passkey" }` or `{ method: "webauthn" }` begins an assertion ceremony WITHOUT beginning enrollment, and answers with `reauth: true` alongside the options. Use it to obtain the assertion the second arm needs.\n\n' +
        '**Enrollment arm.** Any other body must be a full factor proof (the same shape POST /api/auth/step-up takes): a password, a TOTP code, or a completed passkey / security-key assertion. Only then are registration options issued. An account confirmed at its identity provider (GET /api/auth/oidc/reproof, within five minutes) sends `{ method: "oidc" }` instead, which takes that re-proof as the proof and, like a password, clears the second-factor stamp. On an account that already has a second factor a password is refused before it is checked, with 422 `auth.reproof.too_weak` and `meta.methods` naming the proofs that work: a passkey added on the password alone would sign in without the second factor from then on.\n\n' +
        "Which factor you prove changes the session, and the direction is not the obvious one: a strong proof stamps the session second-factor-verified, while a PASSWORD proof deliberately CLEARS that stamp. Registering with a password is authorised by the single-use, session-bound challenge alone and must not silently upgrade password-only authentication into something the rest of the app reads as a second factor.\n\n" +
        "Every refusal on the proof path is the same 401 with the same prose — a missing content type, an unparseable body, a body that is not a valid proof shape, and a wrong password are indistinguishable to the caller. A `totp` proof counts only from an authenticator whose enrollment was confirmed.\n\n" +
        "Each proof on the enrollment arm draws on the account's shared re-proof budget (five per fifteen minutes, the same budget as POST /api/auth/step-up), and every failed proof writes an `auth.mfa.failed` audit row. Once the budget is spent the answer is 429 until the window passes, even for a correct proof.",
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: z.union([
              passkeyReauthRequest,
              passkeyProviderProofRequest,
              stepUpMintSchema,
            ]),
          },
        },
      },
      responses: {
        "200": {
          description:
            "Options issued. Carries `reauth: true` on the re-proof arm and not on the enrollment arm.",
          content: {
            "application/json": {
              schema: z.union([
                dataEnvelope(
                  passkeyReauthOptionsResponse,
                  "PasskeyReauthOptionsEnvelope",
                ),
                dataEnvelope(
                  webauthnOptionsResponse,
                  "PasskeyRegisterOptionsEnvelope",
                ),
              ]),
            },
          },
        },
        "409": {
          description:
            "The re-proof arm asked for a method the account has no credential for — fall back to another factor.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "`auth.reproof.too_weak`: a password on an account that already has a second factor. `meta.methods` names the proofs that would be accepted. Refused before the password is checked, so it spends no attempt.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "401": {
          description:
            "No cookie session, or no acceptable existing-factor proof. One message covers every proof failure so the response cannot be used to probe which part was wrong.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/auth/passkey/register-verify": {
    post: {
      tags: ["Auth"],
      summary: "Finish registering a passkey",
      description:
        "Cookie-only. Verifies the attestation against the challenge minted by register-options and stores the credential as a PRIMARY sign-in credential — a different store from the second-factor security keys under /api/auth/me/mfa/webauthn.\n\n" +
        "The freshness stamp is re-read from the live session row rather than trusted from the earlier request, so an elevation downgraded or revoked between the two calls cannot be carried through the ceremony. The challenge is bound to the user AND the session that created it: presenting one from another context is refused as a missing proof rather than as a bad challenge.\n\n" +
        "The transports the authenticator reports are stored as sent. Nothing about the credential is echoed back — the response is a bare confirmation, and the new row is read through GET /api/auth/passkeys.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: passkeyRegisterVerifyRequest },
        },
      },
      responses: {
        "200": {
          description: "Passkey registered.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ verified: z.literal(true) }),
                "PasskeyRegisterVerifyEnvelope",
              ),
            },
          },
        },
        "400": {
          description:
            "The attestation did not verify, or the registration challenge is unknown or expired. One prose message covers a malformed credential and a failed signature.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "401": {
          description:
            "No cookie session; or the session's factor proof has aged past five minutes; or the challenge belongs to another session. Restart at register-options.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/auth/codex/device-start": {
    post: {
      tags: ["Auth"],
      summary: "Begin connecting a ChatGPT account by device code",
      description:
        "Starts an OAuth device-code grant against the provider and returns the short code plus the page to type it on. Takes no body. Rate-limited 5 per minute per user.\n\n" +
        "The device-auth id that the poll needs is NOT in the response. It is sealed with the rest of the flow state into an encrypted, httpOnly, 15-minute cookie, which means the poll can only be completed by the browser that started the flow and a native client cannot drive this pair at all.\n\n" +
        "Device-code rather than a redirect because the provider only allow-lists localhost callbacks for the public client id, so a hosted deployment has no usable redirect target.",
      responses: {
        "200": {
          description: "Device code issued; the state cookie is set.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                codexDeviceStartResponse,
                "CodexDeviceStartEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/codex/device-poll": {
    post: {
      tags: ["Auth"],
      summary: "Poll a device-code connection to completion",
      description:
        "Called every `intervalSeconds` until it answers `connected`. Takes no body — the flow state comes from the cookie device-start set. Rate-limited 60 per minute per user.\n\n" +
        "On success the credentials are exchanged server-side and stored encrypted on the account, the state cookie is deleted, and any cached insight text is dropped so the next generation runs on the new provider. Stop polling at that point: a further call has no cookie and answers 400.",
      responses: {
        "200": {
          description:
            "Either still waiting for the person to approve, or connected.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                codexDevicePollResponse,
                "CodexDevicePollEnvelope",
              ),
            },
          },
        },
        "400": {
          description:
            "No device-auth attempt is in progress, or the state cookie could not be read. Both mean the same thing to a client: start again at device-start. An unreadable cookie is deleted on the way out.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "502": {
          description:
            "The provider's device endpoint failed or answered unusably. The underlying message is recorded server-side and deliberately not echoed. Restart the flow.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/auth/codex/disconnect": {
    delete: {
      tags: ["Auth"],
      summary: "Disconnect the ChatGPT account",
      description:
        "Clears the stored credentials and marks the connection disconnected, and drops the cached insight text with them so nothing generated through that account is served afterwards. Idempotent: disconnecting an account that was never connected succeeds. Rate-limited 5 per minute per user. Takes no body.\n\n" +
        "Local only — this revokes HealthLog's copy of the credentials. It does not tell the provider to forget the grant; that is done in the provider's own account settings.",
      responses: {
        "200": {
          description: "Disconnected.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ disconnected: z.boolean() }),
                "CodexDisconnectEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
};
