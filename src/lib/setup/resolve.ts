/**
 * The setup state, resolved on the server for one account (1.50): where the
 * person flow stands, the rows of the setup card, and for an admin on a
 * browser session the instance setup and the rows of Admin › Setup.
 *
 * Every row is detected from the domain it is about (a medication exists, a
 * factor is enrolled, the relay is on), so a row completes however it was
 * done, in the flow, in Settings or in the iPhone app. A "no" is a value,
 * shown as settled and never asked again.
 */
import { prisma } from "@/lib/db";
import { loadAiCapabilities } from "@/lib/ai/capabilities/load";
import { resolveModuleMap } from "@/lib/modules/gate";
import { isSurfaceVisible } from "@/lib/modules/surface";
import {
  parseServerSetupSteps,
  type ServerSetupStepId,
} from "@/lib/admin/server-setup";
import { serverSetupOfferedHere } from "@/lib/admin/server-setup-store";
import { HC_DEVICE_PLATFORM } from "@/lib/health-connect/pairing";
import { resolveMfaEnrollment } from "@/lib/auth/mfa-enrollment";
import { isOidcConfigured } from "@/lib/auth/oidc";
import { offhostBackupConfigured } from "@/lib/jobs/offhost-backup";
import { isEmailConfigured } from "@/lib/notifications/senders/email-config";
import { getOuraClientCredentials } from "@/lib/oura/credentials";
import { getPolarClientCredentials } from "@/lib/polar/credentials";
import { getStravaClientCredentials } from "@/lib/strava/credentials";
import { accountPushState } from "@/lib/push-relay/capability";
import { readRecoveryKit } from "@/lib/recovery/kit";
import { userDayKey } from "@/lib/tz/format";
import { resolveStoredTimezone } from "@/lib/tz/resolver";
import { loadOnboardingOffers } from "@/lib/onboarding/load-offers";
import { activeGuardianWhere } from "@/lib/managed-profiles/guardian-where";
import {
  hasEnteredOnboardingFlow,
  readHeldUnitPreferences,
} from "@/lib/onboarding/needs";
import {
  ONBOARDING_RECORD_SELECT,
  toOnboardingStateDto,
} from "@/lib/onboarding/needs-store";
import {
  ledgerStepOf,
  parsePinnedPlan,
  planOf,
  resumeScreen,
  screenOrder,
  segmentOf,
  type FlowState,
} from "@/lib/onboarding/wizard-steps";

import type {
  InstanceSetupState,
  InstanceTaskId,
  PersonSetupState,
  PersonTaskId,
  SetupStateDto,
  SetupTask,
  SetupTaskStatus,
  SetupTaskValue,
} from "./types";
import { isDemoMode } from "@/lib/demo-mode";

/** A deadline closer than this shows as a warning. */
const DEADLINE_WARNING_MS = 7 * 24 * 60 * 60 * 1000;

function task<Id extends string>(
  id: Id,
  status: SetupTaskStatus,
  extra: Partial<Omit<SetupTask<Id>, "id" | "status">> = {},
): SetupTask<Id> {
  return {
    id,
    status,
    value: extra.value ?? null,
    deadline: extra.deadline ?? null,
    deadlineDate: extra.deadlineDate ?? null,
    deadlineTimeZone: extra.deadlineTimeZone ?? null,
    count: extra.count ?? null,
  };
}

function deadlineStatus(deadline: string | null, now: Date): SetupTaskStatus {
  if (!deadline) return "todo";
  return new Date(deadline).getTime() - now.getTime() < DEADLINE_WARNING_MS
    ? "warning"
    : "todo";
}

interface AccountRow {
  id: string;
  role: string;
  createdAt: Date;
  totpConfirmedAt: Date | null;
  mfaEnforced: boolean;
  heightCm: number | null;
  dateOfBirth: Date | null;
  glucoseUnit: string | null;
  unitPreference: string | null;
  healthKitLastSyncedAt: Date | null;
  polarAccessTokenEncrypted: string | null;
  ouraAccessTokenEncrypted: string | null;
  stravaAccessTokenEncrypted: string | null;
  garminApiKeyEncrypted: string | null;
  nightscoutUrlEncrypted: string | null;
  dawarichUrlEncrypted: string | null;
  sparkyfitnessUrlEncrypted: string | null;
  onboardingCompletedAt: Date | null;
  timezone: string | null;
}

const ACCOUNT_SELECT = {
  id: true,
  role: true,
  createdAt: true,
  totpConfirmedAt: true,
  mfaEnforced: true,
  heightCm: true,
  dateOfBirth: true,
  glucoseUnit: true,
  unitPreference: true,
  healthKitLastSyncedAt: true,
  polarAccessTokenEncrypted: true,
  ouraAccessTokenEncrypted: true,
  stravaAccessTokenEncrypted: true,
  garminApiKeyEncrypted: true,
  nightscoutUrlEncrypted: true,
  dawarichUrlEncrypted: true,
  sparkyfitnessUrlEncrypted: true,
  onboardingCompletedAt: true,
  timezone: true,
} as const;

/**
 * Whether the account holds each thing a setup row is about, in one
 * statement: each an indexed `EXISTS` probe, so a large account costs the
 * same as an empty one. Read once per request and shared by the person rows
 * and the instance rows (both carry the second factor).
 */
interface SetupPresence {
  passkey: boolean;
  securityKey: boolean;
  medication: boolean;
  reading: boolean;
  connection: boolean;
  secondChannel: boolean;
}

async function readSetupPresence(
  userId: string,
  now: Date,
): Promise<SetupPresence> {
  const [row] = await prisma.$queryRaw<SetupPresence[]>`
    SELECT
      EXISTS (SELECT 1 FROM passkeys WHERE user_id = ${userId}) AS "passkey",
      EXISTS (SELECT 1 FROM webauthn_mfa_credentials WHERE user_id = ${userId}) AS "securityKey",
      EXISTS (
        SELECT 1 FROM medications m WHERE m.user_id = ${userId}
          AND NOT EXISTS (SELECT 1 FROM medication_merges g WHERE g.medication_id = m.id)
      ) AS "medication",
      EXISTS (
        SELECT 1 FROM measurements WHERE user_id = ${userId} AND deleted_at IS NULL
      ) AS "reading",
      (
        EXISTS (SELECT 1 FROM withings_connections WHERE user_id = ${userId})
        OR EXISTS (
          SELECT 1 FROM whoop_connections
          WHERE user_id = ${userId} AND whoop_user_id IS NOT NULL
        )
        OR EXISTS (SELECT 1 FROM google_health_connections WHERE user_id = ${userId})
        OR EXISTS (
          SELECT 1 FROM import_jobs
          WHERE user_id = ${userId} AND status = 'done'
        )
        OR EXISTS (
          SELECT 1 FROM health_connect_remote_sources
          WHERE user_id = ${userId} AND enabled
        )
        OR EXISTS (
          SELECT 1 FROM devices d
          JOIN api_tokens t ON t.id = d.api_token_id
          WHERE d.user_id = ${userId}
            AND d.platform = ${HC_DEVICE_PLATFORM}
            AND NOT t.revoked
            AND (t.expires_at IS NULL OR t.expires_at > ${now})
        )
      ) AS "connection",
      EXISTS (
        SELECT 1 FROM notification_channels
        WHERE user_id = ${userId} AND enabled AND type IN ('TELEGRAM', 'NTFY')
      ) AS "secondChannel"
  `;
  return row!;
}

async function secondFactorTask<Id extends "second-factor">(
  account: AccountRow,
  presence: SetupPresence,
  now: Date,
): Promise<SetupTask<Id>> {
  if (presence.passkey || presence.securityKey) {
    return task("second-factor" as Id, "done", { value: "passkey" });
  }
  if (account.totpConfirmedAt) {
    return task("second-factor" as Id, "done", { value: "authenticator" });
  }
  const enrollment = await resolveMfaEnrollment(account.id, account);
  const deadline =
    enrollment.state === "grace" && enrollment.dueAt
      ? new Date(enrollment.dueAt).toISOString()
      : null;
  // Read in the profile's zone, so both clients show the same day.
  const zone = deadline ? await resolveStoredTimezone(account.timezone) : null;
  return task("second-factor" as Id, deadlineStatus(deadline, now), {
    deadline,
    deadlineDate:
      deadline && zone ? userDayKey(new Date(deadline), zone) : null,
    deadlineTimeZone: zone,
  });
}

async function personTasks(
  account: AccountRow,
  flow: FlowState,
  presence: SetupPresence,
  secondFactor: SetupTask<"second-factor">,
  now: Date,
): Promise<Array<SetupTask<PersonTaskId>>> {
  const userId = account.id;
  const forSomeoneElse = flow.needs.recordTarget === "someone-else";
  const wantsProfile =
    flow.needs.recordTarget === "someone-else" ||
    flow.needs.recordTarget === "both";
  const [managed, ai, modules] = await Promise.all([
    wantsProfile
      ? prisma.accountGrant.count({
          where: {
            granteeId: userId,
            grantor: { managedProfileAt: { not: null } },
            ...activeGuardianWhere(now),
          },
        })
      : 0,
    forSomeoneElse
      ? null
      : loadAiCapabilities({
          recordId: userId,
          authority: {
            origin: "owner",
            recordUserId: userId,
            actorUserId: userId,
            grantId: null,
          },
          sections: null,
          recordKind: "self",
        }).catch(() => null),
    resolveModuleMap(userId),
  ]);

  const tasks: Array<SetupTask<PersonTaskId>> = [];
  const resume = resumeScreen(flow);
  if (hasEnteredOnboardingFlow({ needs: flow.needs, completedAt: null })) {
    if (resume) tasks.push(task("resume", "todo"));
  }
  if (!forSomeoneElse) {
    tasks.push(task("medication", presence.medication ? "done" : "todo"));
  }
  tasks.push(secondFactor as SetupTask<PersonTaskId>);
  if (!forSomeoneElse) {
    // Not the sex: "no answer" is stored as null, the same as never asked, so
    // a row that waited for it could never close for that person.
    const aboutYou = account.heightCm !== null && account.dateOfBirth !== null;
    tasks.push(task("about-you", aboutYou ? "done" : "todo"));
    tasks.push(task("reading", presence.reading ? "done" : "todo"));
    const sourceConnected =
      account.healthKitLastSyncedAt !== null ||
      account.polarAccessTokenEncrypted !== null ||
      account.ouraAccessTokenEncrypted !== null ||
      account.stravaAccessTokenEncrypted !== null ||
      account.garminApiKeyEncrypted !== null ||
      account.nightscoutUrlEncrypted !== null ||
      account.dawarichUrlEncrypted !== null ||
      account.sparkyfitnessUrlEncrypted !== null ||
      presence.connection;
    tasks.push(task("source", sourceConnected ? "done" : "todo"));
    tasks.push(
      task("second-channel", presence.secondChannel ? "done" : "todo"),
    );
    const coach = ai?.capabilities.coach;
    if (coach && coach.reason !== "operator_disabled") {
      if (coach.available) {
        tasks.push(task("coach", "done", { value: "on" }));
      } else if (coach.reason === "user_disabled") {
        tasks.push(task("coach", "declined", { value: "off" }));
      } else if (coach.reason === "consent_required") {
        tasks.push(task("coach", "todo"));
      } else if (coach.reason === "no_provider" && ai.provider.canConfigure) {
        tasks.push(task("coach", "todo", { value: "add-key" }));
      }
    }
  }
  if (wantsProfile) {
    tasks.push(task("managed-profile", managed > 0 ? "done" : "todo"));
  }
  // A switched-off module leaves no task behind (`setup-task:<id>` in the
  // surface map).
  return tasks.filter((entry) =>
    isSurfaceVisible(`setup-task:${entry.id}`, modules),
  );
}

async function resolvePerson(
  account: AccountRow,
  presence: SetupPresence,
  secondFactor: SetupTask<"second-factor">,
  now: Date,
): Promise<{ person: PersonSetupState; aiOffered: boolean }> {
  const [row, offers] = await Promise.all([
    prisma.onboardingRecord.findUnique({
      where: { userId: account.id },
      select: {
        ...ONBOARDING_RECORD_SELECT,
        planJson: true,
        cardDismissedAt: true,
      },
    }),
    loadOnboardingOffers(account.id),
  ]);
  const demo = isDemoMode();
  const state = toOnboardingStateDto(
    row,
    readHeldUnitPreferences(account),
    offers,
  );
  const pinned = demo
    ? (["you"] as const).slice()
    : parsePinnedPlan(row?.planJson ?? null);
  const flow: FlowState = { ...state, plan: pinned };
  const currentStep = resumeScreen(flow);
  const order = screenOrder(flow);
  const tasks = demo
    ? []
    : await personTasks(account, flow, presence, secondFactor, now);
  const cardDismissed = row?.cardDismissedAt != null;
  const openTasks = tasks.some(
    (row) => row.status === "todo" || row.status === "warning",
  );
  return {
    aiOffered: offers.ai,
    person: {
      firstRunOwed: account.onboardingCompletedAt === null,
      status: currentStep === null ? "done" : "pending",
      currentStep,
      segments: planOf(flow).map((segment) => ({
        id: segment,
        screens: order
          .filter((screen) => segmentOf(screen) === segment)
          .map((screen) => ({
            id: screen,
            status:
              state.steps.find(
                (step) =>
                  step.id === ledgerStepOf(screen, state.needs.recordTarget),
              )?.status ?? "pending",
          })),
      })),
      planned: pinned !== null,
      // Only an account that started the 1.50 flow gets the card; everyone
      // finds the same rows in Settings › Account › Setup.
      cardShown: !demo && pinned !== null && !cardDismissed && openTasks,
      cardDismissed,
      tasks,
    },
  };
}

async function resolveInstance(
  account: AccountRow,
  relayDecision: "on" | "off" | "undecided",
  secondFactor: SetupTask<"second-factor">,
): Promise<InstanceSetupState> {
  const [settings, kit, shared] = await Promise.all([
    prisma.appSettings.findUnique({
      where: { id: "singleton" },
      select: {
        registrationEnabled: true,
        assistantEnabled: true,
        adminAiKeyEncrypted: true,
        glitchtipEnabled: true,
        serverSetupCompletedAt: true,
        serverSetupStepsJson: true,
      },
    }),
    readRecoveryKit().catch(() => null),
    Promise.all([
      getPolarClientCredentials(account.id).then(Boolean),
      getOuraClientCredentials(account.id).then(Boolean),
      getStravaClientCredentials(account.id).then(Boolean),
    ]).catch(() => [false, false, false]),
  ]);
  const steps = parseServerSetupSteps(settings?.serverSetupStepsJson ?? null);
  const stepStatus = (id: ServerSetupStepId) =>
    steps.find((step) => step.id === id)?.status ?? "pending";

  const tasks: Array<SetupTask<InstanceTaskId>> = [
    secondFactor as SetupTask<InstanceTaskId>,
    task("signups", "done", {
      value: settings?.registrationEnabled === false ? "invited" : "anyone",
    }),
  ];
  tasks.push(
    relayDecision === "on"
      ? task("relay", "done", { value: "on" })
      : relayDecision === "off"
        ? task("relay", "declined", { value: "off" })
        : task("relay", "todo"),
  );
  const aiValue: SetupTaskValue =
    settings?.assistantEnabled === false
      ? "off"
      : settings?.adminAiKeyEncrypted
        ? "server-key"
        : "own-keys";
  tasks.push(
    aiValue === "off"
      ? task("ai", "declined", { value: "off" })
      : task(
          "ai",
          stepStatus("ai") === "done" || aiValue === "server-key"
            ? "done"
            : "todo",
          { value: aiValue },
        ),
  );
  if (kit) {
    tasks.push(
      !kit.due
        ? task("recovery", "done", { value: "saved" })
        : kit.confirmedAt
          ? task("recovery", "warning", { value: "key-added" })
          : task("recovery", "todo"),
    );
  }
  tasks.push(task("email", isEmailConfigured() ? "done" : "todo"));
  tasks.push(task("sso", isOidcConfigured() ? "done" : "todo"));
  const services = shared.filter(Boolean).length;
  tasks.push(
    task("services", services > 0 ? "done" : "todo", {
      count: { done: services, total: shared.length },
    }),
  );
  tasks.push(task("backups", offhostBackupConfigured() ? "done" : "todo"));
  tasks.push(
    settings?.glitchtipEnabled
      ? task("error-reporting", "done", { value: "on" })
      : task("error-reporting", "declined", { value: "off" }),
  );

  const currentStep =
    settings?.serverSetupCompletedAt != null
      ? null
      : (steps.find((step) => step.status === "pending")?.id ?? null);
  return {
    status: settings?.serverSetupCompletedAt != null ? "done" : "pending",
    currentStep,
    steps: steps.map(({ id, status }) => ({ id, status })),
    tasks,
  };
}

/**
 * The whole state for one account. `browser` is true for a cookie session:
 * the instance half is published to an admin there only, never to a Bearer
 * token (the app is not an admin client).
 */
export async function resolveSetupState(
  userId: string,
  options: { browser: boolean },
  now: Date = new Date(),
): Promise<SetupStateDto> {
  const account = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: ACCOUNT_SELECT,
  });
  const isAdmin = account.role === "ADMIN";
  const presence = await readSetupPresence(userId, now);
  const secondFactor = await secondFactorTask(account, presence, now);
  const [{ person, aiOffered }, push] = await Promise.all([
    resolvePerson(account, presence, secondFactor, now),
    accountPushState(userId, undefined, { isAdmin }),
  ]);
  const relay = push.relay.operatorDecision;
  const instance =
    isAdmin && options.browser && serverSetupOfferedHere()
      ? await resolveInstance(account, relay, secondFactor)
      : null;
  return { person, instance, offers: { relay, ai: aiOffered } };
}
