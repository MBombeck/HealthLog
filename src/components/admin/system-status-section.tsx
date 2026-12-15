"use client";

import dynamic from "next/dynamic";
import {
  Activity,
  AlertTriangle,
  Bell,
  BellRing,
  Clock,
  Cog,
  Database,
  Globe,
  Key,
  Loader2,
  Map,
  MemoryStick,
  MessageCircle,
  Users,
} from "lucide-react";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { Skeleton } from "@/components/ui/skeleton";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { translateCode } from "@/lib/i18n/translate-code";
import {
  geoLookupState,
  type AdminGeoStatus,
  StatusItem,
  useSystemStatus,
  type FailingQueue,
} from "./_shared";
import { EmptyState } from "@/components/ui/empty-state";

// v1.4.16: Recharts is ~108 KiB Brotli — defer-load the host
// metrics chart so the system-status page only ships it when an admin
// actually opens this view. Splitting at the wrapper boundary (instead
// of per-primitive) keeps Recharts' `findAllByType` reconciliation
// working — same pattern the insights page uses for the scatter chart.
const HostMetricsChart = dynamic(
  () =>
    import("@/components/charts/chart-runtime").then((mod) => ({
      default: mod.HostMetricsChart,
    })),
  {
    ssr: false,
    loading: () => (
      <Skeleton className="bg-muted/40 h-[200px] w-full rounded-xl" />
    ),
  },
);

/**
 * The queues whose jobs gave up, named.
 *
 * Before this, a background job that threw on every single run showed up as one
 * digit in an unnamed `errors` counter, and the module it fed rendered an empty
 * screen as if empty were the answer. A broken queue has to say its own name,
 * so this card is rendered whenever there is anything to report and stays
 * silent otherwise — an operator should be able to trust that a quiet card
 * means quiet queues, which is why the "cannot ask" case renders its own line
 * rather than looking identical to health.
 */
export function FailingJobsCard({
  failingJobs,
}: {
  failingJobs: { windowHours: number; queues: FailingQueue[] } | null;
}) {
  const { t, tCount } = useTranslations();
  const fmt = useFormatters();

  if (failingJobs === null) {
    return (
      <SettingsCard>
        <SettingsCardHeader
          icon={AlertTriangle}
          title={t("admin.failingJobs.title")}
        />
        <p className="text-muted-foreground text-sm">
          {t("admin.failingJobs.unavailable")}
        </p>
      </SettingsCard>
    );
  }

  return (
    <SettingsCard>
      <SettingsCardHeader
        icon={AlertTriangle}
        title={t("admin.failingJobs.title")}
      />
      {failingJobs.queues.length === 0 ? (
        <EmptyState
          variant="plain"
          title={t("admin.failingJobs.none", {
            hours: failingJobs.windowHours,
          })}
          data-testid="failing-jobs-none"
        />
      ) : (
        <ul data-testid="failing-jobs-list" className="space-y-3">
          {failingJobs.queues.map((queue) => (
            <li key={queue.queue} className="text-sm">
              <p className="text-foreground font-medium">
                <span className="font-mono">{queue.queue}</span>{" "}
                <span className="text-destructive font-normal">
                  {tCount("admin.failingJobs.count", queue.failures, {
                    count: queue.failures,
                  })}
                </span>
              </p>
              <p className="text-muted-foreground text-xs">
                {t("admin.failingJobs.lastFailed", {
                  when: fmt.dateTime(queue.lastFailedAt),
                })}
              </p>
              {queue.lastError.length > 0 && (
                <p className="text-muted-foreground mt-0.5 font-mono text-xs break-all">
                  {queue.lastError}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}

export function SystemStatusSection() {
  const { t, tCount } = useTranslations();
  const fmt = useFormatters();
  const { data: status, isError, error, refetch } = useSystemStatus();

  return (
    <div className="space-y-4">
      <HostMetricsChart />
      {/* The page title names this card; a header of its own said
          "System status" a second time under it. */}
      <SettingsCard>
        {status ? (
          <div
            // `system-status-grid` names the answered snapshot. The two
            // branches below it are a load error and a spinner, so the
            // marker cannot stand for a section still waiting on the read.
            data-slot="system-status-grid"
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          >
            <StatusItem
              icon={Database}
              label={t("admin.database")}
              value={
                status.database === "connected"
                  ? t("admin.databaseConnected")
                  : t("admin.databaseError")
              }
              tone={status.database === "connected" ? "success" : "destructive"}
            />
            <StatusItem
              icon={MemoryStick}
              label={t("admin.heapLimitLabel")}
              value={
                status.memory.belowFloor && status.memory.containerLimitMb
                  ? t("admin.memoryBelowFloor", {
                      mb: status.memory.containerLimitMb,
                      floor: status.memory.floorMb,
                    })
                  : status.memory.low
                    ? t("admin.heapLimitLow", { mb: status.memory.heapLimitMb })
                    : t("admin.heapLimitValue", {
                        mb: status.memory.heapLimitMb,
                      })
              }
              tone={
                status.memory.belowFloor || status.memory.low
                  ? "warning"
                  : undefined
              }
            />
            <StatusItem
              icon={Clock}
              label={t("admin.startedAt")}
              value={fmt.dateTime(status.startTime)}
            />
            <StatusItem
              icon={Users}
              label={t("admin.users")}
              value={String(status.counts.users)}
            />
            <StatusItem
              icon={Activity}
              label={t("admin.measurementsCount")}
              value={fmt.integer(status.counts.measurements)}
            />
            <StatusItem
              icon={Key}
              label={t("admin.activeTokens")}
              value={String(status.counts.activeTokens)}
            />
            <StatusItem
              icon={Globe}
              label={t("admin.activeSessions")}
              value={String(status.counts.activeSessions)}
            />
            <StatusItem
              icon={Cog}
              label={t("admin.workerStatus")}
              value={
                status.worker.running
                  ? t("admin.workerRunning")
                  : t("admin.workerStopped")
              }
              tone={status.worker.running ? "success" : "destructive"}
            />
            {status.worker.lastReminderCheck && (
              <StatusItem
                icon={Bell}
                label={t("admin.lastReminderCheck")}
                value={fmt.dateTime(status.worker.lastReminderCheck)}
              />
            )}
            {status.integrations.umami && (
              <StatusItem
                icon={Activity}
                label="Umami"
                value={
                  status.integrations.umami.enabled
                    ? t("common.active")
                    : t("common.disabled")
                }
                tone={
                  status.integrations.umami.enabled ? "success" : "destructive"
                }
              />
            )}
            {status.integrations.glitchtip && (
              <StatusItem
                icon={AlertTriangle}
                label="GlitchTip"
                value={
                  status.integrations.glitchtip.enabled
                    ? t("common.active")
                    : t("common.disabled")
                }
                tone={
                  status.integrations.glitchtip.enabled
                    ? "success"
                    : "destructive"
                }
              />
            )}
            {status.integrations.webPush && (
              <StatusItem
                icon={BellRing}
                label={t("admin.integrationWebPush")}
                value={t("admin.configured")}
                tone="success"
              />
            )}
            {status.integrations.telegram && (
              <StatusItem
                icon={MessageCircle}
                label={tCount(
                  "admin.telegramSendOnly",
                  status.integrations.telegram.sendOnly,
                )}
                value={translateCode(
                  t,
                  "apiErrors",
                  status.integrations.telegram.reason,
                  "apiErrors.telegram.webhook.registrationFailed",
                )}
                tone="warning"
              />
            )}
            {/* v1.4.27 — offline GeoLite2 availability, read from the
                admin status rather than the public /api/version. */}
            <GeoLookupStatusItem geo={status.geo} />
          </div>
        ) : isError ? (
          // P19: surface load failures inline instead of leaving the
          // section spinning forever. The hook throws on non-OK
          // responses, so isError is true on 500s, network errors, etc.
          // v1.4.16 — pair the alert with a Retry button so a
          // transient 500 (rolling deploy, DB blip) doesn't require a
          // full page reload to recover.
          <QueryErrorRow
            inset
            error={error}
            message={t("admin.systemStatusLoadError")}
            onRetry={() => void refetch()}
            retryLabel={t("admin.systemStatusRetry")}
            retrySlot="system-status-retry"
          />
        ) : (
          <div className="flex items-center gap-2">
            <Loader2 className="text-muted-foreground h-4 w-4 animate-spin motion-reduce:animate-none" />
            <span className="text-muted-foreground text-sm">
              {t("admin.loadingStatus")}
            </span>
          </div>
        )}
      </SettingsCard>
      {status && <FailingJobsCard failingJobs={status.failingJobs} />}
    </div>
  );
}

/**
 * How login IPs are placed on this host, as one status tile. Shared by System
 * status and the server setup's privacy step (1.49), so both say it the same
 * way.
 */
export function GeoLookupStatusItem({ geo }: { geo: AdminGeoStatus }) {
  const { t } = useTranslations();
  const state = geoLookupState(geo);
  return (
    <StatusItem
      icon={Map}
      label={t("admin.offlineGeoLabel")}
      value={
        {
          offline: t("admin.offlineGeoEnabled"),
          off: t("admin.offlineGeoOff"),
          chosen: t("admin.offlineGeoChosen", { host: geo.providerHost }),
          default: t("admin.offlineGeoFallback", { host: geo.providerHost }),
        }[state]
      }
      tone={state === "default" ? "warning" : "success"}
    />
  );
}
