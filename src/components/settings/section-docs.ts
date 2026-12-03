import type { AdminSectionSlug } from "@/components/admin/section-slugs";
import type { SettingsSectionSlug } from "@/lib/settings/section-slugs";

/**
 * The one docs page each Settings and Admin section links to.
 *
 * A section explains itself in at most one short line; the longer account
 * lives on the docs site, and the section's header carries exactly one link
 * to it (`DocsLink` beside the title, mounted by the two shells from the
 * `docsHref` their route resolves on the server, so this list stays out of
 * the client bundle). A card does
 * not add a second one: `settings-text-ratchet.test.ts` counts docs links per
 * file and fails on a new one outside the reasoned list.
 *
 * Every URL is written out in full so `docs-site-links-guard.test.ts` reads
 * it and checks the page, anchor included, against the docs repository.
 * Where no page of its own exists yet, the entry points at the section's
 * heading in the settings or admin overview.
 */
export const SETTINGS_DOCS: Record<SettingsSectionSlug, string | null> = {
  account: "https://docs.healthlog.dev/guides/settings-overview/#account",
  security: "https://docs.healthlog.dev/guides/sign-in-and-security/",
  access: "https://docs.healthlog.dev/guides/shared-access/",
  modules: "https://docs.healthlog.dev/guides/settings-overview/#modules",
  integrations: "https://docs.healthlog.dev/guides/integrations/",
  sources: "https://docs.healthlog.dev/guides/source-priority/",
  notifications: "https://docs.healthlog.dev/guides/reminder-channels/",
  layout: "https://docs.healthlog.dev/features/dashboard-customization/",
  environment: "https://docs.healthlog.dev/explanation/environmental-module/",
  anamnesis:
    "https://docs.healthlog.dev/guides/settings-overview/#medical-history",
  score: "https://docs.healthlog.dev/explanation/composite-health-score/",
  thresholds: "https://docs.healthlog.dev/guides/settings-overview/#targets",
  ai: "https://docs.healthlog.dev/guides/ai-providers/",
  coach: "https://docs.healthlog.dev/guides/settings-overview/#coach",
  // The API card's "Endpoints" row opens the reference; that is this
  // section's one docs link.
  api: null,
  mcp: "https://docs.healthlog.dev/guides/mcp-server/",
  export: "https://docs.healthlog.dev/guides/settings-overview/#export--import",
  "health-record":
    "https://docs.healthlog.dev/guides/settings-overview/#health-record",
  privacy: "https://docs.healthlog.dev/explanation/privacy-architecture/",
  advanced: "https://docs.healthlog.dev/account/data-deletion/",
  about: null,
};

export const ADMIN_DOCS: Record<AdminSectionSlug, string | null> = {
  "system-status":
    "https://docs.healthlog.dev/guides/admin-overview/#system-status",
  general: "https://docs.healthlog.dev/guides/admin-overview/#general",
  services:
    "https://docs.healthlog.dev/guides/admin-overview/#push-and-channels",
  integrations: "https://docs.healthlog.dev/guides/admin-overview/#monitoring",
  coach: "https://docs.healthlog.dev/guides/admin-overview/#coach",
  "module-availability":
    "https://docs.healthlog.dev/guides/admin-overview/#module-availability",
  reminders: "https://docs.healthlog.dev/guides/admin-overview/#reminders",
  users: "https://docs.healthlog.dev/guides/admin-overview/#users",
  invites: "https://docs.healthlog.dev/guides/invites/",
  "api-tokens": "https://docs.healthlog.dev/guides/admin-overview/#api-tokens",
  "login-overview":
    "https://docs.healthlog.dev/guides/admin-overview/#login-overview",
  "app-logs": "https://docs.healthlog.dev/guides/admin-overview/#app-logs",
  backups: "https://docs.healthlog.dev/guides/backups/",
  encryption: "https://docs.healthlog.dev/guides/encryption-key-rotation/",
  "danger-zone":
    "https://docs.healthlog.dev/guides/admin-overview/#danger-zone",
  about: "https://docs.healthlog.dev/guides/admin-overview/#about",
};
