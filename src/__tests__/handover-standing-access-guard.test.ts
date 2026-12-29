/**
 * Every standing link, credential, channel and connection has an answer to
 * "what happens to it when a managed profile is handed over".
 *
 * The clinician share link was added with a rule for revocation, for expiry
 * and for the data wipe, and none for the handover: the claim listed the doors
 * it closed by hand and nobody noticed the one that was missing. So the
 * candidates are read off `prisma/schema.prisma` here. A model with a column
 * that holds a token, a secret, an address or a credential, and a `User`
 * column of the same kind, is either ended at the claim
 * (`src/lib/managed-profiles/handover-standing-access.ts`) or listed below
 * with the reason it is not.
 *
 * Its honest limit: it matches column names. A column that stores a
 * credential under a name with none of these words is not seen, and a reason
 * is only as good as whoever wrote it down.
 *
 * Mutation check: drop an entry from `HANDOVER_DELETED_MODELS`, or add a model
 * with a `tokenHash` to the schema, and this names it.
 */
import { describe, expect, it } from "vitest";

import { USER_COLUMNS_OUTSIDE_SETTINGS } from "@/lib/export/account-settings-classes";
import { BACKED_UP_MODELS } from "@/lib/export/backup-plan";
import { restoreDocumentFolders } from "@/lib/export/document-folders-backup";
import {
  emptyRestoreLinks,
  type RestoreContext,
} from "@/lib/export/restore-context";
import type { Prisma } from "@/generated/prisma/client";
import { credentialRevocations } from "@/lib/auth/credential-revocations";
import {
  INSTANCE_SCOPED,
  USER_RESET,
  WIPE_OWNER_FIELDS,
} from "@/lib/data-wipe/wipe-plan";
import {
  endStandingAccessAtHandover,
  HANDOVER_DELETED_MODELS,
  HANDOVER_RESET_COLUMNS,
} from "@/lib/managed-profiles/handover-standing-access";

import { parseWipeSchema } from "./helpers/wipe-schema-shape";

/** `folderUrl` and `url`, never the middle of `hourly`. */
const ADDRESS_COLUMN = /[uU]rl(?![a-z])/;

/** `tokenHash`, never the counts in `promptTokens`. */
const CREDENTIAL_COLUMN =
  /token(?!s)|secret|credential|password|endpoint|ticket|chatId|codeHash|publicKey|clientId|apiKey|KeyEncrypted|webhook|^config$|p256dh/i;

/**
 * On `User` the backup's own verdict names every credential column; the words
 * add the addresses, chains and standing choices beside them, which a backup
 * carries as settings.
 */
const USER_STANDING_COLUMN =
  /token|secret|password|key|clientId|chatId|chain|codex|provider|sharedBy|schedule|autoAiRead|managedAi|oidc|privateHost/i;

/**
 * Why a device or data connection stays. It holds for a connection that only
 * reads from its provider; one that sends the record's data anywhere does not
 * belong under it.
 */
const BRINGS_READINGS_IN =
  "a device or data connection: it only brings readings in, asks its provider for read access and sends nothing of the record, so it gives a former guardian no view of it; ending it would silently stop a sync the person relies on";

/** Standing-looking models the claim leaves alone, each with the reason. */
const KEPT_MODELS: Readonly<Record<string, string>> = {
  WithingsConnection: BRINGS_READINGS_IN,
  WhoopConnection: BRINGS_READINGS_IN,
  GoogleHealthConnection: BRINGS_READINGS_IN,
  Passkey:
    "a sign-in credential. A profile has none, a guardian inside it is refused at every passkey route, and the new owner enrols their own",
  WebauthnMfaCredential:
    "a second factor of the signed-in caller; no route stores one on a profile under a switch",
  MfaRecoveryCode:
    "a second factor of the signed-in caller; no route stores one on a profile under a switch",
  MfaChallenge: "an in-flight sign-in, and a profile cannot sign in",
  OidcNativeHandoff: "an in-flight sign-in, and a profile cannot sign in",
  ManagedProfileHandover:
    "the handover itself: the claim spends the link it came through, and every other link is refused once the profile is no longer managed",
  Device:
    "the phone in the caller's hand. It registers on the guardian's own account only, and their access to the record is the grant the claim settles",
  LiveActivityToken:
    "hangs on a Device row, which is always the guardian's own",
  TelegramReminderMessage:
    "messages already delivered to a guardian's own chat; the row only lets the server take them down again",
  Measurement:
    "names the token a reading arrived with. Where a value came from, not a way in",
  Medication:
    "the address of a public package leaflet, content of the medication",
  MedicationDoseChange:
    "the client's own id of a dose change, not a credential",
  MedicationDoseChangeTombstone:
    "the client's own id of a deleted dose change, not a credential",
  DocumentContentIndex: "blinded search words of a document, not a credential",
  WalletPassRegistration:
    "a phone holding a Wallet pass. The pass is withdrawn at the claim, and the phone has to stay known to be told so",
  FitbitConnection:
    "the removed Fitbit integration's, emptied by migration 0503; nothing reads or writes it",
};

/** The connections that keep their credentials on the account row. */
const CONNECTION_COLUMNS = [
  "withingsClientIdEncrypted",
  "withingsClientSecretEncrypted",
  "whoopClientIdEncrypted",
  "whoopClientSecretEncrypted",
  "googleHealthClientIdEncrypted",
  "googleHealthClientSecretEncrypted",
  "nightscoutUrlEncrypted",
  "nightscoutTokenEncrypted",
  "nightscoutAllowPrivateHost",
  "sparkyfitnessUrlEncrypted",
  "sparkyfitnessApiKeyEncrypted",
  "dawarichUrlEncrypted",
  "dawarichApiKeyEncrypted",
  "dawarichPrefsEncrypted",
  "dawarichAllowPrivateHost",
  "garminApiKeyEncrypted",
  "garminKeyExpiresAt",
  "garminConnectedAt",
  "garminRegion",
  "polarAccessTokenEncrypted",
  "polarUserIdEncrypted",
  "polarClientIdEncrypted",
  "polarClientSecretEncrypted",
  "ouraAccessTokenEncrypted",
  "ouraRefreshTokenEncrypted",
  "ouraClientIdEncrypted",
  "ouraClientSecretEncrypted",
  "ouraScopeDenied",
  "ouraUserId",
  "stravaClientIdEncrypted",
  "stravaClientSecretEncrypted",
  "stravaAccessTokenEncrypted",
  "stravaRefreshTokenEncrypted",
  "stravaAthleteId",
] as const;

/** The same for the columns on the account row. */
const KEPT_COLUMNS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(CONNECTION_COLUMNS.map((c) => [c, BRINGS_READINGS_IN])),
  clientAppSharedBy:
    "names the guardian who lent a provider app. The app is taken back when the grant the claim settles no longer is MANAGE (`settleEndedGrant`)",
  passwordHash: "the new owner's, written by the claim itself",
  oidcIssuer: "the new owner's, written by the claim itself",
  oidcSub: "the new owner's, written by the claim itself",
  totpSecretEncrypted:
    "a second factor of the signed-in caller; no route stores one on a profile under a switch",
  totpConfirmedAt: "says when that second factor was confirmed, nothing more",
  totpLastStep: "the replay guard of that second factor, nothing more",
  ssoSecondFactor:
    "the caller's own sign-in choice, set with a fresh factor on their own account only",
  passkeyUpgradeNudgeDismissed: "whether a hint was put away, not a credential",
  fitbitClientIdEncrypted:
    "the removed Fitbit integration's, emptied by migration 0503; nothing reads or writes it",
  fitbitClientSecretEncrypted:
    "the removed Fitbit integration's, emptied by migration 0503; nothing reads or writes it",
};

const PROFILE = "handed-over-profile";

type Call = { model: string; method: string; args: Record<string, unknown> };

/** A client that records what is asked of it and finds nothing. */
function recorder(): { db: Prisma.TransactionClient; calls: Call[] } {
  const calls: Call[] = [];
  const db = new Proxy(
    {},
    {
      get: (_t, model: string) =>
        new Proxy(
          {},
          {
            get: (_m, method: string) => (args: Record<string, unknown>) => {
              calls.push({ model, method, args });
              if (method === "findUnique") return Promise.resolve(null);
              if (method === "findMany") return Promise.resolve([]);
              return Promise.resolve({ count: 0 });
            },
          },
        ),
    },
  ) as unknown as Prisma.TransactionClient;
  return { db, calls };
}

const modelName = (delegate: string) =>
  delegate.charAt(0).toUpperCase() + delegate.slice(1);

const models = parseWipeSchema();

describe("the handover answers for every standing access", () => {
  const { db, calls: revocations } = recorder();
  credentialRevocations(db, PROFILE);
  const revoked = new Set(revocations.map((c) => modelName(c.model)));
  const deleted = new Set<string>(HANDOVER_DELETED_MODELS);
  const ended = (model: string) => revoked.has(model) || deleted.has(model);

  const candidates = [...models]
    .filter(([name]) => name !== "User" && !(name in INSTANCE_SCOPED))
    .filter(([, shape]) =>
      shape.scalars.some(
        (c) => CREDENTIAL_COLUMN.test(c) || ADDRESS_COLUMN.test(c),
      ),
    )
    .map(([name]) => name);

  it("finds the doors it is looking for", () => {
    expect(candidates.length).toBeGreaterThan(30);
    expect(candidates).toEqual(
      expect.arrayContaining([
        "ClinicianShareLink",
        "CareCalendarFeed",
        "EmergencyCardLink",
        "ApiToken",
        "McpOAuthConnection",
        "NotificationChannel",
        "HealthConnectRemoteSource",
      ]),
    );
  });

  it("every credential-shaped model is ended at the claim or kept with a reason", () => {
    const open = candidates.filter((n) => !ended(n) && !(n in KEPT_MODELS));
    expect(
      open,
      "Decide what a handover does with these: end them in handover-standing-access.ts, or list them in KEPT_MODELS with the reason",
    ).toEqual([]);
  });

  it("every credential-shaped User column is reset at the claim or kept with a reason", () => {
    const verdicts: Readonly<Record<string, string>> =
      USER_COLUMNS_OUTSIDE_SETTINGS;
    const columns = (models.get("User")?.scalars ?? []).filter(
      (c) =>
        verdicts[c] === "CREDENTIAL" ||
        USER_STANDING_COLUMN.test(c) ||
        ADDRESS_COLUMN.test(c),
    );
    expect(columns.length).toBeGreaterThan(40);
    const reset = new Set<string>(HANDOVER_RESET_COLUMNS);
    expect(
      columns.filter((c) => !reset.has(c) && !(c in KEPT_COLUMNS)),
      "Decide what a handover does with these: add them to HANDOVER_RESET_COLUMNS, or to KEPT_COLUMNS with the reason",
    ).toEqual([]);
  });

  it("carries no stale entry and no contradiction", () => {
    for (const [name, reason] of Object.entries(KEPT_MODELS)) {
      expect(candidates, name).toContain(name);
      expect(ended(name), `${name} is both ended and kept`).toBe(false);
      expect(reason.length, name).toBeGreaterThan(30);
    }
    const columns = new Set(models.get("User")?.scalars ?? []);
    for (const [name, reason] of Object.entries(KEPT_COLUMNS)) {
      expect(columns.has(name), name).toBe(true);
      expect(HANDOVER_RESET_COLUMNS as readonly string[]).not.toContain(name);
      expect(reason.length, name).toBeGreaterThan(30);
    }
    for (const name of HANDOVER_DELETED_MODELS) {
      expect(models.get(name)?.scalars, name).toContain("userId");
      // The delete selects by `userId` alone, so it reaches nothing else.
      expect(WIPE_OWNER_FIELDS, name).not.toHaveProperty(name);
    }
    for (const column of HANDOVER_RESET_COLUMNS) {
      expect(columns.has(column), column).toBe(true);
      expect(USER_RESET, column).toHaveProperty(column);
    }
  });

  it("the claim runs the whole plan against the profile it was given", async () => {
    const { db: tx, calls } = recorder();
    await endStandingAccessAtHandover(tx, PROFILE);
    const touched = new Set(calls.map((c) => modelName(c.model)));
    for (const model of [...revoked, ...deleted]) {
      expect(touched, model).toContain(model);
    }
    const read = calls.find(
      (c) => c.model === "user" && c.method === "findUnique",
    );
    expect(Object.keys(read?.args.select as object).sort()).toEqual(
      [...HANDOVER_RESET_COLUMNS].sort(),
    );
    // Nothing is touched but this profile. A profile that held nothing writes
    // no audit row, so every call selects.
    for (const { model, args } of calls) {
      expect(JSON.stringify(args.where) ?? "", model).toContain(PROFILE);
    }
  });
});

/**
 * The models above that a backup carries, each with the step that restores it
 * and a file section holding one row. Such a step leaves the account as the
 * claim left it when the copy holds a former guardian's setup
 * (`ctx.links.guardianSetupEndedAt`).
 */
const RESTORED_MODELS: Readonly<
  Record<
    string,
    { restore: (ctx: RestoreContext) => Promise<void>; section: object }
  >
> = {
  DocumentFolderSource: {
    restore: restoreDocumentFolders,
    section: {
      documentFolderSources: [
        { kind: "SERVER_FOLDER", folderRef: "guardian", enabled: true },
      ],
    },
  },
};

describe("what ends at the claim does not come back with a copy", () => {
  it("knows the restore of every ended model a backup carries", () => {
    const carried = HANDOVER_DELETED_MODELS.filter((model) =>
      (BACKED_UP_MODELS as readonly string[]).includes(model),
    );
    expect(
      Object.keys(RESTORED_MODELS).sort(),
      "Leave the model out of the restore when `ctx.links.guardianSetupEndedAt` is set, and list its step in RESTORED_MODELS",
    ).toEqual([...carried].sort());
  });

  it("none of them touches the account when the copy is a former guardian's", async () => {
    for (const [model, { restore, section }] of Object.entries(
      RESTORED_MODELS,
    )) {
      const run = async (guardianSetupEndedAt: Date | null) => {
        const { db: tx, calls } = recorder();
        const ctx = {
          tx,
          ownerId: PROFILE,
          payload: section,
          skips: [],
          cleared: {},
          links: { ...emptyRestoreLinks(), guardianSetupEndedAt },
        } as unknown as RestoreContext;
        await restore(ctx);
        const writes = calls.filter((c) => !c.method.startsWith("find"));
        return { writes, skips: ctx.skips };
      };
      expect((await run(null)).writes.length, model).toBeGreaterThan(0);
      const left = await run(new Date());
      expect(left.writes, model).toEqual([]);
      expect(left.skips.length, `${model} is not reported`).toBeGreaterThan(0);
    }
  });
});

describe("a link that names its creator is ended with the creator's access", () => {
  it("covers every model with a createdById on somebody's record", () => {
    const { db, calls } = recorder();
    credentialRevocations(db, PROFILE);
    const byCreator = calls
      .filter((c) => JSON.stringify(c.args.where).includes('"createdById"'))
      .map((c) => modelName(c.model))
      .sort();
    const minted = [...models]
      .filter(
        ([, shape]) =>
          shape.scalars.includes("userId") &&
          shape.scalars.includes("createdById"),
      )
      .map(([name]) => name)
      .sort();
    expect(minted.length).toBeGreaterThanOrEqual(5);
    expect(byCreator).toEqual(minted);
  });
});
