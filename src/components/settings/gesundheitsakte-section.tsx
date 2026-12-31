"use client";

/**
 * v1.18.0 — Settings → Gesundheitsakte (health record).
 *
 * The full health-record export is a distinct concept — a complete,
 * clinician-ready record (PDF + FHIR R4 + a combined zip package) — and earns
 * its own top-level settings home rather than sharing the page with the
 * generic CSV / JSON data-out paths.
 *
 * The `doctorReport` module governs the data layer, not the Settings
 * entry-point: as of v1.18.6.1 the nav entry always shows (the health record
 * is a flagship export capability and should never silently vanish from
 * Settings). The server-side `/api/export/health-record` route is the hard
 * enforcement — it refuses with a 403 `module.disabled` envelope when the
 * account has opted out, so a disabled doctor-report surface cannot be
 * reached over a Bearer token either.
 *
 * v1.25.7 — the clinician share-link surface (formerly the standalone
 * "Freigabe" section) folds in here as a labelled "Sharing" group below the
 * export panel: a time-boxed read-only link is a sharing face of the SAME
 * health record. `/settings/sharing` 301-redirects to
 * `/settings/health-record#sharing`. The backing model, the
 * `/api/share-links` routes, and the public `/c/[token]` view are unchanged.
 */

import Link from "next/link";
import { CalendarSync, Share2 } from "lucide-react";

import { useModuleEnabled } from "@/hooks/use-module-enabled";
import { useModuleSwitchHref } from "@/hooks/use-module-switch-href";
import { useMounted } from "@/hooks/use-mounted";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { useRecordSurfacePart } from "@/hooks/use-record-surface";
import { useTranslations } from "@/lib/i18n/context";
import { ModuleSwitchCard } from "@/components/settings/module-switch";
import { HealthRecordExportPanel } from "@/components/settings/report-selection/selection-panel";
import { InlineAction } from "@/components/ui/inline-action";
import { SectionHeading } from "@/components/ui/section-heading";
import { SharingSection } from "@/components/settings/sharing-section";
import { CareCalendarFeedCard } from "@/components/settings/care-calendar-feed-card";
import { ReportScheduleCard } from "@/components/settings/report-schedule-card";
import { PageFoot } from "@/components/layout/page-foot";

export function GesundheitsakteSection() {
  const { t } = useTranslations();
  // Each part follows its own routes' rule (`RECORD_PAGE_SURFACES`): in one's
  // own record all four render; the guardian of a managed profile holds the
  // report, its schedule and the care calendar; an adult's delegate at MANAGE
  // holds the report. The clinician links stay the owner's.
  const doctorReport = useRecordSurfacePart(
    "/settings/health-record",
    "doctorReport",
  );
  const reportSchedule = useRecordSurfacePart(
    "/settings/health-record",
    "reportSchedule",
  );
  const shareLinks = useRecordSurfacePart(
    "/settings/health-record",
    "shareLinks",
  );
  const careCalendar = useRecordSurfacePart(
    "/settings/health-record",
    "careCalendar",
  );
  // With the record's module off the server refuses both, so only the switch
  // stands there; inside somebody else's record, which has no switch here, a
  // line says so. Read after hydration: the account payload can arrive before it.
  const mounted = useMounted();
  const { inSharedRecord } = useRecordCapabilities();
  const reportSwitch = useModuleSwitchHref()("doctorReport");
  const moduleOn = useModuleEnabled("doctorReport");
  const reportOn = !mounted || moduleOn;
  const emergencyCard = useRecordSurfacePart("/emergency-card", "card");

  // v1.18.6 — the visible page heading + subtitle come from the shared
  // `<SettingsSectionFrame>` in the route; the export panel is the primary
  // surface, with the share-links group sequenced below it.
  return (
    <div className="space-y-10">
      {doctorReport || reportSchedule ? (
        <div className="space-y-4">
          <ModuleSwitchCard modules={["doctorReport"]} />

          {inSharedRecord && !reportOn ? (
            <p
              data-slot="report-switched-off"
              className="text-muted-foreground text-sm"
            >
              {t("settings.healthRecord.errorModuleDisabled")}
              {reportSwitch ? (
                <>
                  {" "}
                  <InlineAction asChild size="sm">
                    <Link href={reportSwitch}>
                      {t("settings.sections.modules.title")}
                    </Link>
                  </InlineAction>
                </>
              ) : null}
            </p>
          ) : null}

          {doctorReport && reportOn ? <HealthRecordExportPanel /> : null}

          {/* The same report, filed into the documents on its own once a
              month, quarter or year has closed. Uses the selection chosen
              above. */}
          {reportSchedule && reportOn ? <ReportScheduleCard /> : null}
        </div>
      ) : null}

      {shareLinks ? (
        <section id="sharing" className="scroll-mt-28 space-y-3">
          <SectionHeading
            icon={Share2}
            title={t("settings.sections.sharing.title")}
          />
          <SharingSection />
        </section>
      ) : null}

      {/* Booked visits and care dates coming due, as a calendar the person
          subscribes to: another way the record leaves the app. */}
      {careCalendar ? (
        <section id="calendar" className="scroll-mt-28 space-y-3">
          <SectionHeading
            icon={CalendarSync}
            title={t("careFeed.sectionTitle")}
          />
          <CareCalendarFeedCard />
        </section>
      ) : null}

      {/* The emergency card and its QR link, one more way out of the record:
          a page of its own (also in the account menu), so a line at the foot
          rather than a card that holds nothing but the link. */}
      {emergencyCard ? (
        <PageFoot
          links={[
            {
              href: "/emergency-card",
              label: t("nav.emergencyCard"),
              slot: "emergency-card-entry",
            },
          ]}
        />
      ) : null}
    </div>
  );
}
