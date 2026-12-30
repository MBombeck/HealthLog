import type { ModuleKey } from "@/lib/modules/registry";

/**
 * Every Settings card the command palette lists on its own, with the anchor
 * that lands on it (`/settings/<section>#<anchor>`).
 *
 * Most anchors are the `anchor` prop of the card's `SettingsCardHeader`; a
 * few are older wrapper ids (the integration providers, `#channels`,
 * `#sharing`, `#thresholds`, the reminder and Coach memory cards). The test
 * `settings-cards.test.ts` reads the settings sources and fails when an
 * anchor listed here exists nowhere, so a renamed card cannot quietly turn
 * into a link to the top of its page.
 *
 * Left out on purpose: notices that come and go (the passkey nudge, a
 * pending handover decision, score change notices, the AI operator notice),
 * cards that only exist when the operator configured a channel (Telegram,
 * ntfy, Web Push, email, document sources, the central Codex switch), and
 * sections that are a single card, where the section entry is the card.
 */
export interface SettingsCardEntry {
  /**
   * The settings section slug, or a module's page under it
   * (`modules/<module>`, `layout/<module>`).
   */
  section: string;
  anchor: string;
  /** i18n key of the card title, as the card itself renders it. */
  titleKey: string;
  /** Shown only while one of these modules is on. */
  modules?: ReadonlyArray<ModuleKey>;
}

export const SETTINGS_CARDS: ReadonlyArray<SettingsCardEntry> = [
  // ── Account ──
  { section: "account", anchor: "avatar", titleKey: "settings.avatar.title" },
  { section: "account", anchor: "profile", titleKey: "settings.profile" },
  {
    section: "account",
    anchor: "display",
    titleKey: "settings.displayCard.title",
  },
  { section: "account", anchor: "theme", titleKey: "nav.theme" },
  // ── Security ──
  {
    section: "security",
    anchor: "two-factor",
    titleKey: "settings.security.totp.title",
  },
  {
    section: "security",
    anchor: "security-keys",
    titleKey: "settings.security.keys.title",
  },
  { section: "security", anchor: "passkeys", titleKey: "settings.passkeys" },
  {
    section: "security",
    anchor: "password",
    titleKey: "settings.passwordTitle",
  },
  // ── Access ──
  {
    section: "access",
    anchor: "share-invite",
    titleKey: "recordSharing.invite.title",
  },
  {
    section: "access",
    anchor: "managed-profiles",
    titleKey: "recordSharing.managed.title",
  },
  {
    section: "access",
    anchor: "shared-by-you",
    titleKey: "recordSharing.given.title",
  },
  {
    section: "access",
    anchor: "shared-with-you",
    titleKey: "recordSharing.received.title",
  },
  {
    section: "access",
    anchor: "record-activity",
    titleKey: "recordSharing.activity.title",
  },
  // ── Privacy ──
  {
    section: "privacy",
    anchor: "encryption",
    titleKey: "settings.privacy.encryption.title",
  },
  {
    section: "privacy",
    anchor: "who-has-access",
    titleKey: "settings.privacy.whoHasAccess.title",
  },
  {
    section: "privacy",
    anchor: "workout-routes",
    titleKey: "settings.privacy.workoutRoutes.title",
  },
  {
    section: "privacy",
    anchor: "stored-data",
    titleKey: "settings.privacy.stored.title",
  },
  {
    section: "privacy",
    anchor: "retention",
    titleKey: "settings.privacy.retention.title",
  },
  {
    section: "privacy",
    anchor: "delete-data",
    titleKey: "settings.privacy.delete.title",
  },
  {
    section: "privacy",
    anchor: "privacy-posture",
    titleKey: "settings.privacy.posture.title",
  },
  {
    section: "security",
    anchor: "sessions",
    titleKey: "settings.security.sessionsTitle",
  },
  {
    section: "security",
    anchor: "trusted-devices",
    titleKey: "settings.security.trustedDevices.title",
  },
  {
    section: "security",
    anchor: "security-activity",
    titleKey: "settings.security.activityTitle",
  },
  // ── Integrations: the two lists, then each anchor opens that sheet ──
  {
    section: "integrations",
    anchor: "sources",
    titleKey: "settings.integrationList.sources",
  },
  {
    section: "integrations",
    anchor: "withings",
    titleKey: "settings.withings",
  },
  { section: "integrations", anchor: "whoop", titleKey: "settings.whoop" },
  {
    section: "integrations",
    anchor: "google-health",
    titleKey: "settings.googleHealth",
  },
  {
    section: "integrations",
    anchor: "apple-health",
    titleKey: "settings.appleHealth.title",
  },
  { section: "integrations", anchor: "polar", titleKey: "settings.polar" },
  { section: "integrations", anchor: "oura", titleKey: "settings.oura" },
  { section: "integrations", anchor: "strava", titleKey: "settings.strava" },
  {
    section: "integrations",
    anchor: "nightscout",
    titleKey: "settings.nightscout",
  },
  {
    section: "integrations",
    anchor: "import-health-connect-remote",
    titleKey: "settings.sections.export.import.healthConnectRemote.title",
  },
  {
    section: "integrations",
    anchor: "garmin",
    titleKey: "settings.garmin",
  },
  {
    section: "integrations",
    anchor: "sparkyfitness",
    titleKey: "settings.sparkyfitness",
    modules: ["nutrients"],
  },
  {
    section: "integrations",
    anchor: "nutrient-intake",
    titleKey: "settings.sections.sources.nutrients.title",
    modules: ["nutrients"],
  },
  // ── Integrations: channels ──
  {
    section: "integrations",
    anchor: "channels",
    titleKey: "settings.sections.integrations.channelsHeading",
  },
  { section: "integrations", anchor: "webhook", titleKey: "settings.webhook" },
  // ── Health record ──
  {
    section: "health-record",
    anchor: "health-record",
    titleKey: "settings.healthRecord.title",
  },
  {
    section: "health-record",
    anchor: "share-link-create",
    titleKey: "settings.sharing.createTitle",
  },
  {
    section: "health-record",
    anchor: "share-links-active",
    titleKey: "settings.sharing.activeTitle",
  },
  {
    section: "health-record",
    anchor: "report-schedule",
    titleKey: "reportSchedule.title",
  },
  {
    section: "health-record",
    anchor: "calendar",
    titleKey: "careFeed.title",
  },
  // ── Export and import ──
  {
    section: "export",
    anchor: "measurements-csv",
    titleKey: "settings.sections.export.cards.measurementsCsv.title",
  },
  {
    section: "export",
    anchor: "medications-csv",
    titleKey: "settings.sections.export.cards.medicationsCsv.title",
  },
  {
    section: "export",
    anchor: "mood-csv",
    titleKey: "settings.sections.export.cards.moodCsv.title",
  },
  {
    section: "export",
    anchor: "full-backup",
    titleKey: "settings.sections.export.cards.fullBackup.title",
  },
  {
    section: "export",
    anchor: "import-apple-health",
    titleKey: "settings.sections.export.import.appleHealth.title",
  },
  {
    section: "export",
    anchor: "import-health-connect",
    titleKey: "settings.sections.export.import.healthConnect.title",
  },
  {
    section: "export",
    anchor: "import-fit",
    titleKey: "settings.sections.export.import.fit.title",
  },
  {
    section: "export",
    anchor: "import-gadgetbridge",
    titleKey: "settings.sections.export.import.recordFile.gadgetbridge.title",
  },
  {
    section: "export",
    anchor: "import-fhir-bundle",
    titleKey: "settings.sections.export.import.recordFile.fhirBundle.title",
  },
  {
    section: "export",
    anchor: "import-json",
    titleKey: "settings.sections.export.import.json.title",
  },
  {
    section: "export",
    anchor: "import-csv",
    titleKey: "settings.sections.export.import.csv.title",
  },
  {
    section: "export",
    anchor: "import-dose-history",
    titleKey: "settings.sections.export.import.doseHistory.title",
  },
  {
    section: "export",
    anchor: "import-labs-csv",
    titleKey: "recordImport.row.labs",
  },
  {
    section: "export",
    anchor: "import-medications-csv",
    titleKey: "recordImport.row.medications",
  },
  {
    section: "export",
    anchor: "import-daylio-csv",
    titleKey: "recordImport.row.daylio",
  },
  // ── Thresholds ──
  {
    section: "thresholds",
    anchor: "glucose-reference",
    titleKey: "settings.glucoseReference.title",
  },
  {
    section: "thresholds",
    anchor: "thresholds",
    titleKey: "thresholds.cardTitle",
  },
  // ── Notifications ──
  {
    section: "notifications",
    anchor: "mood-reminder",
    titleKey: "notifications.moodReminder.title",
    modules: ["mood"],
  },
  {
    section: "notifications",
    anchor: "low-stock",
    titleKey: "notifications.lowStock.title",
    modules: ["medications"],
  },
  {
    section: "notifications",
    anchor: "dose-snooze",
    titleKey: "settings.sections.notifications.snooze.title",
    modules: ["medications"],
  },
  {
    section: "notifications",
    anchor: "vorsorge-reminders",
    titleKey: "notifications.checkupReminders.title",
  },
  {
    section: "notifications",
    anchor: "security-alerts",
    titleKey: "notifications.eventSecurityAlert",
  },
  {
    section: "notifications",
    anchor: "lasting-change",
    titleKey: "notifications.eventMeasurementAnomaly",
  },
  {
    section: "notifications",
    anchor: "sync-stalled",
    titleKey: "notifications.eventSyncStalled",
  },
  {
    section: "notifications",
    anchor: "per-channel",
    titleKey: "settings.sections.notifications.matrixLink",
  },
  // ── Anamnesis ──
  {
    section: "anamnesis",
    anchor: "ai-inclusion",
    titleKey: "records.aiInclusion.cardTitle",
    modules: ["coach", "insights"],
  },
  {
    section: "anamnesis",
    anchor: "conditions",
    titleKey: "records.conditions.cardTitle",
    modules: ["coach"],
  },
  {
    section: "anamnesis",
    anchor: "about-me",
    titleKey: "settings.ai.aboutMe.title",
    modules: ["coach", "insights"],
  },
  {
    section: "anamnesis",
    anchor: "life-circumstances",
    titleKey: "records.life.cardTitle",
  },
  {
    section: "anamnesis",
    anchor: "allergies",
    titleKey: "records.allergies.cardTitle",
  },
  {
    section: "anamnesis",
    anchor: "family-history",
    titleKey: "records.family.cardTitle",
  },
  {
    section: "anamnesis",
    anchor: "emergency",
    titleKey: "records.emergency.cardTitle",
  },
  {
    section: "anamnesis",
    anchor: "screening-hints",
    titleKey: "records.life.screening.cardTitle",
  },
  // ── Modules > Medications ──
  {
    section: "modules/medications",
    anchor: "medicine-registry",
    titleKey: "settings.sections.medications.registry.title",
    modules: ["medications"],
  },
  {
    section: "modules/medications",
    anchor: "injection-sites",
    titleKey: "settings.globalExcludedInjectionSitesLabel",
    modules: ["medications"],
  },
  // ── Environment ──
  {
    section: "environment",
    anchor: "home-location",
    titleKey: "settings.sections.environment.home.title",
    modules: ["environment"],
  },
  {
    section: "environment",
    anchor: "travel",
    titleKey: "settings.sections.environment.travel.title",
    modules: ["environment"],
  },
  {
    section: "environment",
    anchor: "weather-backfill",
    titleKey: "settings.sections.environment.backfill.title",
    modules: ["environment"],
  },
  {
    section: "environment",
    anchor: "air-quality",
    titleKey: "settings.sections.environment.airQuality.title",
    modules: ["environment"],
  },
  // ── AI ──
  {
    section: "ai",
    anchor: "ai-provider",
    titleKey: "settings.ai.activeProviderHeading",
  },
  {
    section: "ai",
    anchor: "provider-chain",
    titleKey: "settings.ai.providerChain.title",
  },
  {
    section: "ai",
    anchor: "provider-chains",
    titleKey: "settings.ai.namedChains.title",
  },
  {
    section: "ai",
    anchor: "coach-budget",
    titleKey: "settings.ai.coachBudgetHeading",
  },
  {
    section: "ai",
    anchor: "ai-usage",
    titleKey: "settings.ai.usage.title",
  },
  {
    section: "ai",
    anchor: "response-timeout",
    titleKey: "settings.ai.responseTimeoutHeading",
  },
  {
    section: "ai",
    anchor: "auto-read",
    titleKey: "settings.ai.autoRead.title",
  },
  {
    section: "ai",
    anchor: "ai-consent",
    titleKey: "settings.ai.consent.title",
  },
  { section: "ai", anchor: "ai-runtime", titleKey: "settings.ai.runtimeTitle" },
  // ── Coach ──
  {
    section: "coach",
    anchor: "coach-activate",
    titleKey: "settings.coach.state.title",
  },
  {
    section: "coach",
    anchor: "coach-preferences",
    titleKey: "insights.coach.settingsTitle",
  },
  {
    section: "notifications",
    anchor: "coach-nudge",
    titleKey: "notifications.coachNudge.title",
  },
  {
    section: "coach",
    anchor: "coach-memory",
    titleKey: "settings.ai.coachMemory.title",
  },
  {
    section: "coach",
    anchor: "coach-conversations",
    titleKey: "settings.ai.coachConversations.title",
  },
  // ── API ──
  {
    section: "api",
    anchor: "api-tokens",
    titleKey: "settings.tokenList.title",
  },
  {
    section: "api",
    anchor: "api-address",
    titleKey: "settings.tokenList.api.title",
  },
  // ── MCP ──
  {
    section: "mcp",
    anchor: "mcp-enable",
    titleKey: "settings.mcp.enableTitle",
  },
  {
    section: "mcp",
    anchor: "mcp-connections",
    titleKey: "settings.mcp.connectionsTitle",
  },
  {
    section: "mcp",
    anchor: "mcp-tokens",
    titleKey: "settings.mcp.tokensTitle",
  },
  // ── Advanced ──
  {
    section: "advanced",
    anchor: "danger-zone",
    titleKey: "settings.dangerZone",
  },
  {
    section: "advanced",
    anchor: "delete-account",
    titleKey: "settings.deleteAccountCardTitle",
  },
];

/**
 * The Arrangement hub's sub-pages, each its own entry. A module's page shows
 * only while the module is on.
 */
export const SETTINGS_LAYOUT_PAGES: ReadonlyArray<{
  slug: string;
  titleKey: string;
  module?: ModuleKey;
}> = [
  { slug: "dashboard", titleKey: "settings.sections.layout.dashboard.title" },
  { slug: "insights", titleKey: "settings.sections.layout.insights.title" },
  {
    slug: "medications",
    titleKey: "settings.sections.layout.medications.title",
    module: "medications",
  },
  {
    slug: "labs",
    titleKey: "settings.sections.layout.labs.title",
    module: "labs",
  },
  {
    slug: "illness",
    titleKey: "settings.sections.layout.illness.title",
    module: "illness",
  },
  {
    slug: "documents",
    titleKey: "settings.sections.layout.documents.title",
    module: "inboundDocuments",
  },
  { slug: "checkups", titleKey: "settings.sections.layout.checkups.title" },
  {
    slug: "vaccinations",
    titleKey: "modules.vaccinations.label",
    module: "vaccinations",
  },
  {
    slug: "workouts",
    titleKey: "modules.workouts.label",
    module: "workouts",
  },
];

/**
 * The module pages under Settings > Modules (`/settings/modules/<slug>`),
 * each its own entry while its module is on.
 */
export const SETTINGS_MODULE_PAGES: ReadonlyArray<{
  slug: string;
  titleKey: string;
  module: ModuleKey;
}> = [
  {
    slug: "medications",
    titleKey: "settings.sections.modules.pages.medications.title",
    module: "medications",
  },
  {
    slug: "mood",
    titleKey: "settings.sections.modules.pages.mood.title",
    module: "mood",
  },
  {
    slug: "labs",
    titleKey: "settings.sections.modules.pages.labs.title",
    module: "labs",
  },
];
