"use client";

/**
 * Client-only renderer that picks the admin section body for a slug. Lives
 * next to the route page so the shell can stay a server component while the
 * auth-gated body remains a client component.
 *
 * Each section is its own chunk, loaded when its slug renders: the route
 * shows one section, but importing all of them statically put every admin
 * card (and what they reach: the backup upload flow, the audit-log CSV
 * writer, the AI usage levels, zod through their request schemas) on the
 * first load of every admin page. Same pattern as
 * `src/components/settings/settings-section-loader.tsx`. A section that
 * stacks several cards imports them together and renders once all have
 * arrived, so the stack does not grow card by card. The body waits for
 * `useAuth()` anyway, so nothing here is server-rendered either way.
 */

import dynamic from "next/dynamic";
import { Children, type ComponentType, type JSX, type ReactNode } from "react";

import { useAuth } from "@/hooks/use-auth";
import { AdminCardBoundary } from "@/components/admin/admin-card-boundary";
import { RevealWhenSettled } from "@/components/ui/reveal-when-settled";
import { Skeleton } from "@/components/ui/skeleton";
import type { AdminSectionSlug } from "@/components/admin/section-slugs";

interface RendererProps {
  slug: AdminSectionSlug;
}

/** One section body, framed. */
function framed(...cards: ComponentType[]): ComponentType {
  return function Section() {
    return (
      <SectionFrame>
        {cards.map((Card, i) => (
          <Card key={i} />
        ))}
      </SectionFrame>
    );
  };
}

/**
 * One loader per slug, one `import()` per card file: a second `import()` of
 * the same file elsewhere in this module would emit a second copy of it.
 */
const LOADERS: Record<AdminSectionSlug, () => Promise<ComponentType>> = {
  "system-status": () =>
    Promise.all([
      import("@/components/admin/system-status-section"),
      import("@/components/admin/version-migrations-card"),
      import("@/components/admin/setup-health-card"),
      import("@/components/admin/support-report-card"),
      import("@/components/admin/measurement-maintenance-card"),
      import("@/components/admin/dense-intraday-fold-card"),
      import("@/components/admin/pulse-day-mean-card"),
    ]).then(([status, version, setup, support, maintenance, fold, pulse]) => {
      const Body = framed(
        status.SystemStatusSection,
        // The running build, its image line, and whether the database
        // caught up with it.
        version.VersionMigrationsCard,
        // The setup health check list, with the way back into the server
        // setup.
        setup.SetupHealthCard,
        // The redacted report for a bug report.
        support.SupportReportCard,
        // The table maintenance after the tombstone purge.
        maintenance.MeasurementMaintenanceCard,
        // How long raw intraday samples stay before the fold.
        fold.DenseIntradayFoldCard,
        // The pulse day-mean method, dry run before apply.
        pulse.PulseDayMeanCard,
      );
      return function SystemStatus() {
        // The status cards grow as their reads land (host metrics, workers,
        // queues); revealed together so the maintenance card below is not
        // pushed down the page three times while they load.
        return (
          <RevealWhenSettled fallback={<SectionLoading tall />}>
            <Body />
          </RevealWhenSettled>
        );
      };
    }),
  general: () =>
    import("@/components/admin/general-settings-section").then((m) =>
      framed(m.GeneralSettingsSection),
    ),
  // Push in one place: which channels the server offers, the Web Push keys,
  // the relay for the App Store app, and whether deliveries get through
  // (with a test push).
  services: () =>
    Promise.all([
      import("@/components/admin/services-section"),
      import("@/components/admin/web-push-vapid-section"),
      import("@/components/admin/push-relay-section"),
      import("@/components/admin/notification-health-card"),
    ]).then(([services, vapid, relay, health]) =>
      framed(
        services.ServicesSection,
        vapid.WebPushVapidSection,
        relay.PushRelaySection,
        health.NotificationHealthCard,
      ),
    ),
  integrations: () =>
    import("@/components/admin/integrations-group-section").then((m) =>
      framed(m.IntegrationsGroupSection),
    ),
  // One Coach area: surface toggles and operator config first, then the two
  // feedback-quality tables. Server-wide module availability is its own
  // section, since it gates every module, not just the coach.
  coach: () =>
    Promise.all([
      import("@/components/admin/assistant-section"),
      import("@/components/admin/ai-usage-section"),
      import("@/components/admin/ai-server-key-section"),
      import("@/components/admin/central-codex-section"),
      import("@/components/admin/provider-health-section"),
      import("@/components/admin/coach-feedback-section"),
      import("@/components/admin/ai-quality-section"),
    ]).then(([assistant, usage, key, codex, health, feedback, quality]) =>
      framed(
        assistant.AssistantSection,
        usage.AiUsageSection,
        key.AiServerKeySection,
        codex.CentralCodexSection,
        health.ProviderHealthSection,
        feedback.CoachFeedbackSection,
        quality.AiQualitySection,
      ),
    ),
  // The operator-side server-wide module on/off; the user-facing module
  // settings pick from what is available here.
  "module-availability": () =>
    import("@/components/admin/module-availability-section").then((m) =>
      framed(m.ModuleAvailabilitySection),
    ),
  reminders: () =>
    import("@/components/admin/reminders-section").then((m) =>
      framed(m.RemindersSection),
    ),
  users: () =>
    import("@/components/admin/user-management-section").then((m) =>
      framed(m.UserManagementSection),
    ),
  // The full invite table (status, redemptions, revocation) is a workflow of
  // its own, next to the account list rather than under it.
  invites: () =>
    import("@/components/admin/invite-tokens-section").then((m) =>
      framed(m.InviteTokensSection),
    ),
  "api-tokens": () =>
    import("@/components/admin/api-token-overview-section").then((m) =>
      framed(m.ApiTokenOverviewSection),
    ),
  "login-overview": () =>
    import("@/components/admin/login-overview-section").then((m) =>
      framed(m.LoginOverviewSection),
    ),
  "app-logs": () =>
    import("@/components/admin/app-log-preview-section").then((m) =>
      framed(m.AppLogPreviewSection),
    ),
  // The verdict across every backup first, then two cards, two independent
  // failure modes: the copies held in this database, then the copies that
  // reached the operator's bucket.
  backups: () =>
    Promise.all([
      import("@/components/admin/recovery-readiness-card"),
      import("@/components/admin/backups-section"),
      import("@/components/admin/offhost-backups-section"),
    ]).then(([readiness, backups, offhost]) =>
      framed(
        readiness.RecoveryReadinessCard,
        backups.BackupsSection,
        offhost.OffhostBackupsSection,
      ),
    ),
  encryption: () =>
    import("@/components/admin/encryption-section").then((m) =>
      framed(m.EncryptionSection),
    ),
  "danger-zone": () =>
    import("@/components/admin/danger-zone-section").then((m) =>
      framed(m.DangerZoneSection),
    ),
  // The settings About section, reused as-is.
  about: () =>
    import("@/components/settings/about-section").then((m) =>
      framed(m.AboutSection),
    ),
};

/** The section's place while its chunk loads on a switch between sections. */
function SectionLoading({ tall = false }: { tall?: boolean }) {
  return (
    <div data-slot="admin-section-loading">
      <Skeleton
        className={
          tall ? "h-[40rem] w-full rounded-xl" : "h-64 w-full rounded-xl"
        }
      />
    </div>
  );
}

const SECTIONS = Object.fromEntries(
  Object.entries(LOADERS).map(([slug, load]) => [
    slug,
    dynamic(load, {
      loading: () => <SectionLoading tall={slug === "system-status"} />,
    }),
  ]),
) as Record<AdminSectionSlug, ComponentType>;

export function AdminSectionRenderer({
  slug,
}: RendererProps): JSX.Element | null {
  const { user } = useAuth();

  // The admin shell layout already gates non-admins via `<AuthShell>`,
  // but the auth hook is async — return nothing on the first render so
  // we don't flash sub-section UI to a non-admin who's about to get
  // redirected to `/`.
  if (!user || user.role !== "ADMIN") return null;

  const Section = SECTIONS[slug];
  return <Section />;
}

/**
 * The card-stack wrapper for a section. The visible heading lives in
 * `<AdminShell>`, which reads the section's i18n keys itself.
 */
function SectionFrame({ children }: { children: ReactNode }) {
  // Each card fails alone: one that throws while rendering paints an error
  // card in its place instead of taking its neighbours down with it.
  return (
    <div className="space-y-4">
      {Children.map(children, (card) => (
        <AdminCardBoundary>{card}</AdminCardBoundary>
      ))}
    </div>
  );
}
