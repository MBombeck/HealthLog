/**
 * The bare-destructive read-failure family: several settings cards rendered a
 * failed read as a bare `text-destructive` line with no way to recover. Each is
 * forced into its query error state and must now render the shared
 * `query-error-row` primitive with a retry control — an alert is foreground
 * content, and a read failure has to be retryable.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({
    data: undefined,
    isLoading: false,
    isError: true,
    refetch: vi.fn(),
  }),
  useMutation: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn() }),
}));

// The reminders card reads the Coach capability off `/api/auth/me`; the
// react-query mock above carries no context for the real hook to read.
vi.mock("@/hooks/use-ai-capability", () => ({
  useAiCapability: () => ({
    available: true,
    reason: null,
    onDeviceAllowed: true,
  }),
  // #1267 — the about-me save's abort, from the response-timeout setting.
  useAboutMeSaveTimeoutMs: () => 90_000,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/settings",
  useSearchParams: () => new URLSearchParams(),
}));

import { I18nProvider } from "@/lib/i18n/context";
import { SecuritySessionsCard } from "../security-sessions-card";
import { SecurityActivityCard } from "../security-activity-card";
import { TrustedDevicesCard } from "../trusted-devices-card";
import { CoachMemorySection } from "../coach-memory-section";
import { CoachRemindersSection } from "../coach-reminders-section";
import { AboutMeNoteManager } from "@/components/records/about-me-note-manager";
import { AllergyFreeTextNote } from "@/components/records/allergy-free-text-note";
import { HealthConnectRemoteCard } from "../import-panel/health-connect-remote-card";
import { RecordFileImportSource } from "../import-panel/record-file-import-card";
import { FitImportSource } from "../import-panel/fit-import-card";
import { HealthConnectImportSource } from "../import-panel/health-connect-import-card";
import { DoseSnoozeRow } from "../dose-snooze-card";
import { EmailCard } from "../email-card";
import { TelegramCard } from "../telegram-card";
import { NtfyCard } from "../ntfy-card";
import { WebhookCard } from "../webhook-card";
import { ServicesSection } from "@/components/admin/services-section";
import { GeneralSettingsSection } from "@/components/admin/general-settings-section";
import { AssistantSection } from "@/components/admin/assistant-section";
import { ModuleAvailabilitySection } from "@/components/admin/module-availability-section";
import { GlitchtipSection } from "@/components/admin/glitchtip-section";
import { UmamiSection } from "@/components/admin/umami-section";
import { RemindersSection } from "@/components/admin/reminders-section";
import { WebPushVapidSection } from "@/components/admin/web-push-vapid-section";
import { UserManagementSection } from "@/components/admin/user-management-section";
import { AboutSection } from "../about-section";
import { DashboardLayoutSection } from "../dashboard-layout-section";
import { MoodSection } from "../mood-section";
import { ThresholdsEditorSection } from "../thresholds-editor-section";
import { WorkoutRoutesCard } from "../workout-routes-card";
import { GlucoseReferenceCard } from "../glucose-reference-card";
import { LabsModuleSettings } from "@/components/labs/labs-settings";

function renderCard(node: React.ReactNode) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">{node}</I18nProvider>,
  );
}

const cases: Array<[string, () => React.ReactNode]> = [
  ["SecuritySessionsCard", () => <SecuritySessionsCard isAuthenticated />],
  ["SecurityActivityCard", () => <SecurityActivityCard isAuthenticated />],
  ["TrustedDevicesCard", () => <TrustedDevicesCard isAuthenticated />],
  ["CoachMemorySection", () => <CoachMemorySection isAuthenticated />],
  ["CoachRemindersSection", () => <CoachRemindersSection isAuthenticated />],
  ["AboutMeNoteManager", () => <AboutMeNoteManager />],
  ["AllergyFreeTextNote", () => <AllergyFreeTextNote />],
  // 1.49.0: the folder import showed an empty card, the file imports a
  // silent status, and the snooze setting its default as if it were stored.
  ["HealthConnectRemoteCard", () => <HealthConnectRemoteCard />],
  ["DoseSnoozeRow", () => <DoseSnoozeRow isAuthenticated />],
  // The channel cards and the admin switch cards showed a failed read as
  // their switches' defaults: every service on, the MFA requirement off.
  ["EmailCard", () => <EmailCard isAuthenticated />],
  ["TelegramCard", () => <TelegramCard isAuthenticated />],
  ["NtfyCard", () => <NtfyCard isAuthenticated />],
  ["WebhookCard", () => <WebhookCard isAuthenticated />],
  ["ServicesSection", () => <ServicesSection />],
  ["GeneralSettingsSection", () => <GeneralSettingsSection />],
  ["AssistantSection", () => <AssistantSection />],
  ["ModuleAvailabilitySection", () => <ModuleAvailabilitySection />],
  ["GlitchtipSection", () => <GlitchtipSection />],
  ["UmamiSection", () => <UmamiSection />],
  ["RemindersSection", () => <RemindersSection />],
  ["WebPushVapidSection", () => <WebPushVapidSection />],
  // A header switch showed "off" next to the failure, or with none at all.
  ["WorkoutRoutesCard", () => <WorkoutRoutesCard />],
  ["GlucoseReferenceCard", () => <GlucoseReferenceCard />],
  ["LabsModuleSettings", () => <LabsModuleSettings />],
  // These kept their loading line for good.
  ["UserManagementSection", () => <UserManagementSection />],
  ["ThresholdsEditorSection", () => <ThresholdsEditorSection id="t" />],
  ["DashboardLayoutSection", () => <DashboardLayoutSection id="d" />],
  ["AboutSection", () => <AboutSection />],
];

describe("settings read-error family — a read failure is foreground and recoverable", () => {
  it.each(cases)("%s renders a query-error row with retry", (_name, node) => {
    const html = renderCard(node());
    expect(html).toContain('data-slot="query-error-row"');
    // No switch stands in for the state the read could not fetch.
    expect(html).not.toContain('role="switch"');
    expect(html).toContain('data-slot="query-error-row-retry"');
    // No bare red line: the alert is the primitive now.
    expect(html).not.toContain('<p role="alert" class="text-destructive');
  });
});

it("the mood settings say the failure of their one read once", () => {
  const html = renderCard(<MoodSection />);
  expect(html.split('data-slot="query-error-card"')).toHaveLength(2);
  expect(html).not.toContain("animate-spin");
});

// The file imports are rows on the page with their step in a sheet. A failed
// status read turns the row's chip to Error and its meta to the load failure;
// the sheet opens on the shared query-error row with Retry (`ImportSource`).
const sources: Array<[string, () => React.ReactNode]> = [
  [
    "RecordFileImportSource (Gadgetbridge)",
    () => <RecordFileImportSource kind="gadgetbridge" />,
  ],
  ["FitImportSource", () => <FitImportSource />],
  ["HealthConnectImportSource", () => <HealthConnectImportSource />],
];

describe("import sources — a failed status read is said on the row", () => {
  it.each(sources)(
    "%s shows the Error chip and the load failure",
    (_n, node) => {
      const html = renderCard(<ul>{node()}</ul>);
      expect(html).toContain('data-status="failed"');
      expect(html).toContain('data-slot="status-chip"');
      expect(html).toContain("Could not load");
      expect(html).not.toContain('<p role="alert" class="text-destructive');
    },
  );
});
