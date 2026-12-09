"use client";

import { useMemo } from "react";
import { StatTile } from "@/components/admin/_stat-tile";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";
import {
  Cpu,
  Fingerprint,
  Globe,
  KeyRound,
  type LucideIcon,
} from "lucide-react";
import { SwitchRow } from "@/components/ui/switch-row";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";
import { queryKeys } from "@/lib/query-keys";
import { PasswordInput as SharedPasswordInput } from "@/components/ui/password-input";
import type { UpdateChannel } from "@/lib/admin/update-channel";
import { apiGet, apiPut } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";

/**
 * Re-export the canonical password input so admin sections have access to
 * the same accessible (aria-labelled) toggle the settings sections use.
 * The earlier in-file copy lacked an aria-label which surfaced as a
 * `button-name` violation on `/admin/integrations` and
 * `/admin/users` (axe-core, WCAG 2.1.2).
 */
export const PasswordInput = SharedPasswordInput;

export interface AdminUser {
  id: string;
  username: string;
  email: string | null;
  role: string;
  createdAt: string;
  // v1.23 — per-user "require a second factor" override.
  mfaEnforced: boolean;
  // Document vault — per-user storage-quota override in bytes; null means
  // the instance-wide default applies.
  documentQuotaBytes: number | null;
  passkeyCount: number;
  /** A record its Guardians run; they delete it, an admin does not. */
  managedProfile: boolean;
  /**
   * Set while the account is pending deletion: when the purge job erases
   * it, and who asked (the account itself, a Guardian of the managed
   * profile, or an admin). The row offers "Undo deletion" until then.
   */
  deletion: {
    requestedAt: string;
    purgeAt: string | null;
    requestedBy: "self" | "guardian" | "admin";
  } | null;
}

export interface WorkerStatus {
  running: boolean;
  startedAt: string | null;
  lastHeartbeat: string | null;
  lastReminderCheck: string | null;
  lastWithingsSync: string | null;
  lastInsightsRun: string | null;
  jobsProcessed: number;
}

/** One queue with exhausted-retry failures, as `/api/admin/status` reports it. */
export interface FailingQueue {
  queue: string;
  failures: number;
  lastFailedAt: string;
  lastError: string;
}

export interface SystemStatus {
  version: string;
  nodeVersion: string;
  gitCommit: string;
  buildTime: string;
  startTime: string;
  database: string;
  /**
   * The process's heap ceiling; `low` when it is below what a long-used
   * account needs. `containerLimitMb` is the container's memory limit
   * (`null` when there is none or it cannot be read), `belowFloor` when it is
   * under the supported floor of `floorMb`.
   */
  memory: {
    heapLimitMb: number;
    low: boolean;
    containerLimitMb: number | null;
    floorMb: number;
    belowFloor: boolean;
  };
  worker: WorkerStatus;
  /**
   * Queues whose jobs exhausted their retries recently. `null` means the
   * deployment has no pg-boss schema to ask (web-only); an empty `queues`
   * array means it was asked and nothing is failing. The two are rendered
   * differently on purpose — absence is not health.
   */
  failingJobs: { windowHours: number; queues: FailingQueue[] } | null;
  counts: {
    users: number;
    measurements: number;
    medications: number;
    intakeEvents: number;
    activeTokens: number;
    activeSessions: number;
  };
  integrations: {
    umami: { configured: boolean; enabled: boolean } | null;
    glitchtip: { configured: boolean; enabled: boolean } | null;
    webPush: { configured: boolean } | null;
  };
  /** Login-IP geolocation state (admin-only since v1.42). */
  geo: AdminGeoStatus;
}

export interface AdminSettings {
  registrationEnabled: boolean;
  /** The assistant master switch (Admin › Coach, the server setup's AI step). */
  assistantEnabled: boolean;
  // v1.23 — instance-wide "require a second factor" policy.
  mfaRequired: boolean;
  // The same for admin accounts, and the grace period in days.
  mfaRequiredForAdmins: boolean;
  mfaGraceDays: number;
  defaultLocale: string;
  telegramGlobal: boolean;
  ntfyGlobal: boolean;
  webPushGlobal: boolean;
  webPushVapidPublicKey: string | null;
  webPushVapidSubject: string | null;
  webPushVapidConfigured: boolean;
  apiGlobal: boolean;
  umamiEnabled: boolean;
  umamiScriptUrl: string | null;
  umamiWebsiteId: string | null;
  glitchtipEnabled: boolean;
  glitchtipDsn: string | null;
  glitchtipEnvironment: string | null;
  /** A report left this host successfully inside the delivery window. */
  glitchtipReportsDelivering: boolean;
  /** A report has left this host successfully at some point. */
  glitchtipEverDelivered: boolean;
  /**
   * Why the last attempt failed, when that failure is newer than the last
   * success. A short classification, never a remote response body.
   */
  glitchtipLastFailureReason: string | null;
  /** How long a successful send stands for before the badge stops claiming it. */
  glitchtipDeliveryWindowHours: number;
  reminderLateMinutes: number;
  reminderMissedMinutes: number;
  // v1.4.25 — null means "fall back to Europe/Berlin in the resolver".
  defaultUserTimezone: string | null;
  // Document vault — the two admin-tunable limits (bytes on the wire; the
  // UI edits them as MB / GB). The per-file cap clamps to the hard 100 MiB
  // ceiling server-side.
  documentMaxFileBytes: number;
  documentQuotaBytes: number;
}

export interface AdminAuditEntry {
  id: string;
  action: string;
  ipAddress: string | null;
  location: string | null;
  // v1.4.27 — populated from the bundled GeoLite2-ASN MMDB at
  // audit-creation time. Both nullable: older rows, private/loopback
  // IPs, and offline-miss rows stay valid.
  asn: number | null;
  carrier: string | null;
  details: string | null;
  createdAt: string;
  /** The record the row is filed under. */
  user: { id: string; username: string } | null;
  /**
   * Who acted, when that is not the record's own account (a guardian inside
   * a managed profile, a delegate on a shared record). `username` is null
   * when the acting account has since been deleted.
   */
  actor: AuditActor | null;
}

export interface AuditActor {
  id: string;
  username: string | null;
}

/** The acting account as one display string, or null for a self-action. */
export function auditActorName(
  actor: AuditActor | null | undefined,
  deletedLabel: string,
): string | null {
  if (!actor) return null;
  return actor.username ?? deletedLabel;
}

/**
 * "by <account>" under the record name, for a row somebody else wrote
 * inside that record. Renders nothing for a self-action.
 */
export function AuditActedBy({
  actor,
  className,
}: {
  actor: AuditActor | null | undefined;
  className?: string;
}) {
  const { t } = useTranslations();
  const name = auditActorName(actor, t("admin.auditActorDeleted"));
  if (name === null) return null;
  return (
    <span
      data-slot="audit-acted-by"
      className={cn("text-muted-foreground", className)}
    >
      {t("admin.auditActedBy", { name })}
    </span>
  );
}

export interface ApiTokenInfo {
  id: string;
  name: string;
  permissions: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  revoked: boolean;
  user: { id: string; username: string };
}

/** The meaning a status tile's value carries. */
export type StatusTone = "success" | "warning" | "destructive";

/**
 * Tone → classes for a status tile's value line.
 *
 * `--success` and `--warning` clear AA as text on the tile's `bg-muted/50`
 * surface, so they tint the wording directly. `--destructive` does not: it is
 * AA on the card itself (4.85:1 in the light theme) but the tile paints a
 * muted wash over that card, and the tinted value measures 3.97:1 there —
 * under the 4.5:1 floor. That is what axe reports on `/admin` whenever the
 * process serving the page is not the worker and the worker row goes red.
 *
 * So the destructive tone takes the shape the other status rows already use
 * (the medication detail status row, the invite-token chips): the token
 * paints a small indicator and the wording stays in `text-foreground`. The
 * word itself ("Stopped", "Error") states the condition, so nothing hangs on
 * the colour alone.
 */
const STATUS_TONE_CLASS: Record<StatusTone, string> = {
  success: "text-success",
  warning: "text-warning",
  destructive: "text-foreground",
};

/**
 * The console's label/value tile. Four hand-rolled variants of this box used
 * to exist side by side; `StatTile` is the one, and this is the thin adapter
 * the status grids call (the `tone` they pass decides how the VALUE reads,
 * which is why it cannot just be `StatTile` under a different name).
 */
export function StatusItem({
  icon,
  label,
  value,
  tone,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
  tone?: StatusTone;
}) {
  return (
    <StatTile
      icon={icon}
      label={label}
      value={
        tone === "destructive" ? (
          <span className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              data-slot="status-item-indicator"
              className="bg-destructive size-2 shrink-0 rounded-full"
            />
            {value}
          </span>
        ) : (
          value
        )
      }
      valueClassName={tone ? STATUS_TONE_CLASS[tone] : undefined}
    />
  );
}

export function SettingsToggle({
  label,
  description,
  icon,
  checked,
  onCheckedChange,
  disabled,
}: {
  label: string;
  description?: string;
  icon?: LucideIcon;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled: boolean;
}) {
  // The admin toggles are `SwitchRow`, like every other switch with a name:
  // a 56 px row that takes the card's inset inside `SettingRows`.
  return (
    <SwitchRow
      label={label}
      description={description}
      icon={icon}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
    />
  );
}

export function useAdminSettings() {
  return useQuery({
    queryKey: queryKeys.adminSettings(),
    queryFn: async () => {
      return apiGet<AdminSettings>("/api/admin/settings");
    },
  });
}

export function useUpdateSettings() {
  const queryClient = useQueryClient();
  const { t } = useTranslations();
  return useMutation({
    mutationFn: async (data: Record<string, unknown>) => {
      await apiPut("/api/admin/settings", data);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.adminSettings() });
      toast.success(t("common.saved"));
    },
    onError: (err) => {
      showErrorToast(localizedApiError(err, t, "admin.settingsSaveError"), {
        cause: err,
      });
    },
  });
}

/**
 * Shared `auth.*` audit-action label map. Two surfaces consume it
 * today (`/admin/login-overview` and the dashboard recent-activity
 * preview), and any future audit feed will need the same translation
 * lookup. New auth actions are added here once instead of being
 * copy-pasted into every consumer.
 */
export function useAuthActionLabels(): Record<string, string> {
  const { t, locale } = useTranslations();
  return useMemo(
    () => ({
      "auth.register": t("admin.authRegister"),
      // v1.42 (#959) — a managed profile taken over by its person.
      "auth.claim": t("admin.authClaim"),
      "auth.login": t("admin.authLogin"),
      "auth.login.passkey": t("admin.authLoginPasskey"),
      "auth.login.password": t("admin.authLoginPassword"),
      "auth.login.failed": t("admin.authLoginFailed"),
      "auth.logout": t("admin.authLogout"),
      "auth.passkey.register": t("admin.authPasskeyRegister"),
      "auth.passkey.delete": t("admin.authPasskeyDelete"),
      "auth.token.autoissue.native": t("admin.authTokenAutoissueNative"),
      "auth.token.refresh": t("admin.authTokenRefresh"),
      "auth.token.revoke": t("admin.authTokenRevoke"),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale],
  );
}

/**
 * The audit actions that record a refused credential. One list for every
 * surface that marks a row as failed (the login overview table, the recent
 * activity card on the admin overview, the CSV export), so a refused Bearer
 * token or refresh cannot read as a success on one of them while another
 * calls it failed.
 */
const FAILED_AUTH_ACTIONS: ReadonlySet<string> = new Set([
  "auth.login.failed",
  "auth.mfa.failed",
  "auth.bearer.failure",
  "auth.token.refresh.failed",
  "auth.refresh.reuse",
  "auth.stepup.mint.failed",
]);

/** Whether an audit row records a refused credential. */
export function isFailedAuthAction(action: string): boolean {
  return FAILED_AUTH_ACTIONS.has(action);
}

/**
 * v1.4.25 — Provider column for the Login-Übersicht.
 *
 * The audit log doesn't have a dedicated `provider` field; the action
 * name itself encodes how the login happened (`auth.login.passkey`,
 * `auth.bearer.success`, …). We derive a coarse provider tag from
 * the action so admins can see at a glance whether each row is a
 * password, passkey, API token, or OAuth (Withings) event.
 *
 * Keep the mapping exhaustive — every `auth.*` action that lands in
 * the audit table must resolve to one of `password | passkey |
 * api_token | withings | unknown`. New actions are wired here once,
 * mirroring the convention established by `useAuthActionLabels`.
 */
export type AuthProvider =
  "password" | "passkey" | "api_token" | "withings" | "unknown";

export function providerForAction(action: string): AuthProvider {
  if (
    action === "auth.login.passkey" ||
    action === "auth.passkey.register" ||
    action === "auth.passkey.delete"
  ) {
    return "passkey";
  }
  if (
    action === "auth.login.password" ||
    action === "auth.password.change" ||
    // Failed sign-ins go through the password endpoint — the passkey
    // flow has its own `auth.login.failed` row but `details.reason`
    // disambiguates further; for the column tag, "password" is the
    // truthful summary of how the credential was offered.
    action === "auth.login.failed"
  ) {
    return "password";
  }
  if (
    action === "auth.bearer.success" ||
    action === "auth.bearer.failure" ||
    action === "auth.token.autoissue.native" ||
    action === "auth.token.refresh" ||
    action === "auth.token.refresh.failed" ||
    action === "auth.token.refresh.revoke" ||
    action === "auth.refresh.grace" ||
    action === "auth.refresh.reuse" ||
    action === "auth.token.revoke"
  ) {
    return "api_token";
  }
  if (action.startsWith("auth.withings")) {
    return "withings";
  }
  return "unknown";
}

const AUTH_PROVIDER_ICONS = {
  password: KeyRound,
  passkey: Fingerprint,
  api_token: Cpu,
  withings: Globe,
  unknown: Globe,
} as const;

export function iconForAuthProvider(
  provider: AuthProvider,
): React.ComponentType<{ className?: string }> {
  return AUTH_PROVIDER_ICONS[provider];
}

/**
 * i18n label map for the Provider column. Keys match `AuthProvider`
 * so callers can index directly: `labels[providerForAction(action)]`.
 */
export function useAuthProviderLabels(): Record<AuthProvider, string> {
  const { t, locale } = useTranslations();
  return useMemo(
    () => ({
      password: t("admin.providerPassword"),
      passkey: t("admin.providerPasskey"),
      api_token: t("admin.providerApiToken"),
      withings: t("admin.providerWithings"),
      unknown: t("admin.providerUnknown"),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale],
  );
}

/**
 * v1.4.27 — Fold a GeoLite2 `autonomous_system_organization`
 * string down to a short DACH carrier label. The MMDB returns the
 * verbose legal-entity name ("Deutsche Telekom AG", "1&1 Telecom
 * GmbH", "Telefónica Germany GmbH & Co. OHG"); the admin overview
 * needs a glanceable chip ("Telekom", "Vodafone", "1&1", "O2").
 *
 * The match is case-insensitive substring against the canonical
 * carrier name; unknown organisations fall through to the original
 * string so the chip still carries provenance.
 */
export function carrierShortLabel(rawAsnOrg: string): string {
  const haystack = rawAsnOrg.toLowerCase();
  if (haystack.includes("telekom")) return "Telekom";
  if (haystack.includes("vodafone")) return "Vodafone";
  if (haystack.includes("1&1")) return "1&1";
  // Telefónica / O2 / Telefonica Germany / O2 Deutschland → "O2"
  if (haystack.includes("telefonica") || haystack.includes("telefónica")) {
    return "O2";
  }
  if (haystack.includes("o2 ") || haystack.endsWith(" o2")) return "O2";
  return rawAsnOrg;
}

/**
 * v1.4.25 — Build the CSV record set for the audit-log export.
 *
 * Pulled out of the section component so the column order, header
 * mapping, and provider/outcome derivation are reachable from a
 * pure unit test without rendering the React tree. The maintainer's spec pins
 * the column order at `timestamp → user → IP → location → provider
 * → outcome` (email is absent from the audit-log API and would
 * require schema/API changes that are out of scope). `action` and
 * `details` follow so the export keeps the full triage payload.
 *
 * v1.4.27: the `carrier` column lands between `location` and
 * `provider` so the geo-derived fields stay grouped.
 *
 * `actedBy` follows `user` (#1403): a row written inside another account's
 * record (a guardian in a managed profile) is filed under that record, and
 * without the acting account beside it the export read as the record's own
 * action. Empty for a self-action.
 *
 * `formatTimestamp` is injected (not imported) so the production
 * callsite passes the user-tz formatter (`formatInUserTz`) while the
 * unit test passes a deterministic stub.
 */
export interface AuditCsvEntry {
  createdAt: string;
  action: string;
  ipAddress: string | null;
  location: string | null;
  // v1.4.27 — both optional so legacy fixture data that predates
  // the column landing still compiles against this shape.
  carrier?: string | null;
  asn?: number | null;
  details: string | null;
  user: { id: string; username: string } | null;
  actor?: AuditActor | null;
}

export interface AuditCsvLabels {
  timestamp: string;
  user: string;
  actedBy: string;
  deletedAccount: string;
  ip: string;
  location: string;
  carrier: string;
  provider: string;
  outcome: string;
  action: string;
  details: string;
  outcomeFailed: string;
  outcomeSuccess: string;
  unknownUser: string;
  providerLabels: Record<AuthProvider, string>;
}

export interface AuditCsvRecord {
  timestamp: string;
  user: string;
  actedBy: string;
  ip: string;
  location: string;
  carrier: string;
  provider: string;
  outcome: string;
  action: string;
  details: string;
  // Index signature so the record satisfies the structural
  // `ExportableRecord` contract used by `toCSV`. Fixed columns above
  // still drive the order of the emitted CSV.
  [key: string]: string;
}

export function buildAuditLogCsvRecords(
  entries: AuditCsvEntry[],
  labels: AuditCsvLabels,
  formatTimestamp: (iso: string) => string,
): AuditCsvRecord[] {
  return entries.map((entry) => {
    const provider = providerForAction(entry.action);
    const isFailed = isFailedAuthAction(entry.action);
    return {
      timestamp: formatTimestamp(entry.createdAt),
      user: entry.user?.username ?? labels.unknownUser,
      actedBy: auditActorName(entry.actor, labels.deletedAccount) ?? "",
      ip: entry.ipAddress ?? "",
      location: entry.location ?? "",
      carrier: entry.carrier ? carrierShortLabel(entry.carrier) : "",
      provider: labels.providerLabels[provider],
      outcome: isFailed ? labels.outcomeFailed : labels.outcomeSuccess,
      action: entry.action,
      details: entry.details ?? "",
    };
  });
}

export function auditLogCsvHeaderLabels(
  labels: AuditCsvLabels,
): Record<keyof AuditCsvRecord, string> {
  return {
    timestamp: labels.timestamp,
    user: labels.user,
    actedBy: labels.actedBy,
    ip: labels.ip,
    location: labels.location,
    carrier: labels.carrier,
    provider: labels.provider,
    outcome: labels.outcome,
    action: labels.action,
    details: labels.details,
  };
}

export function useSystemStatus() {
  return useQuery({
    queryKey: queryKeys.adminStatus(),
    queryFn: async () => {
      return apiGet<SystemStatus>("/api/admin/status");
    },
  });
}

/** Helpful-rate tint shared by the AI-quality + Coach-feedback tables.
 * The standard urgency ramp (the medication-status-pill precedent):
 * ≥80 % success, ≥50 % warning, below destructive — a sub-50 % helpful
 * rate is a genuine quality alarm, and the percent label always carries
 * the exact value alongside the tint. */
export function helpfulRateColour(rate: number): string {
  if (rate >= 0.8) return "text-success";
  if (rate >= 0.5) return "text-warning";
  return "text-destructive";
}

export interface PublicVersion {
  version: string;
  buildSha: string | null;
  builtAt: string | null;
  /** The image line, resolved by the server (`update-channel.ts`). */
  channel: UpdateChannel;
  offlineGeoEnabled?: boolean;
  // Host of the online geo provider the runtime falls back to when the
  // offline tier is absent (host of IP_GEO_LOOKUP_URL, default ipwho.is).
  // Optional so legacy /api/version responses still satisfy the shape.
  geoProviderHost?: string;
}

/** How login IPs are placed on this host, as `/api/admin/status` reports it. */
export interface AdminGeoStatus {
  /** `offline`, `online` or `off` (IP_GEO_LOOKUP_DISABLED). */
  lookup: "offline" | "online" | "off";
  /** The operator named the provider in IP_GEO_LOOKUP_URL. */
  providerChosen: boolean;
  /** Host of the online provider (IP_GEO_LOOKUP_URL, default ipwho.is). */
  providerHost: string;
}

/**
 * The geo row's state. Offline, switched off, or a provider the operator
 * named are all decisions and read as fine; only the unconfigured default
 * warns, because it sends every login IP to a third party nobody chose.
 */
export function geoLookupState(
  geo: AdminGeoStatus,
): "offline" | "off" | "chosen" | "default" {
  if (geo.lookup === "offline") return "offline";
  if (geo.lookup === "off") return "off";
  return geo.providerChosen ? "chosen" : "default";
}

/** Shared `/api/version` reader for the version tile (version, build SHA,
 * update check). The geo state comes from `/api/admin/status`. */
export function usePublicVersion() {
  return useQuery({
    queryKey: queryKeys.publicVersion(),
    queryFn: async () => {
      return apiGet<PublicVersion>("/api/version");
    },
    staleTime: 5 * 60_000,
  });
}
