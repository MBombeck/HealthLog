"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ClipboardList, Plus } from "lucide-react";

import { useContextLinks } from "@/components/layout/context-links";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { PageFoot } from "@/components/layout/page-foot";
import { PageHeader } from "@/components/ui/page-header";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiGet } from "@/lib/api/api-fetch";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import type { ProfileSummaryPayload } from "@/lib/records/profile-summary";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";

function profileFactLabel(label: string, t: (key: string) => string): string {
  const keys: Record<string, string> = {
    SMOKING_STATUS: "records.profileFacts.smokingLabel",
    ALCOHOL_PATTERN: "records.profileFacts.alcoholLabel",
    SHIFT_SCHEDULE: "records.profileFacts.shiftLabel",
  };
  return keys[label] ? t(keys[label]) : label;
}

function profileFactValue(
  label: string,
  value: string,
  t: (key: string) => string,
): string {
  const supported = new Set([
    "SMOKING_STATUS",
    "ALCOHOL_PATTERN",
    "SHIFT_SCHEDULE",
  ]);
  return supported.has(label)
    ? t(`records.profileFacts.values.${label}.${value}`)
    : value;
}

/** Whether the summary holds anything; a card shows only with entries. */
export function hasProfileSummaryData(summary: ProfileSummaryPayload): boolean {
  return (
    summary.allergies.length > 0 ||
    summary.familyHistory.length > 0 ||
    summary.facts.length > 0
  );
}

/**
 * Bounded profile facts, intentionally free of mutation controls. A section
 * without entries is not drawn (`src/lib/data/shown.ts`).
 */
export function ProfileSummary({
  summary,
}: {
  summary: ProfileSummaryPayload;
}) {
  const { t } = useTranslations();

  return (
    <div className="space-y-4" data-slot="profile-summary">
      {summary.allergies.length ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("records.allergies.cardTitle")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2" data-slot="profile-summary-allergies">
              {summary.allergies.map((allergy) => (
                <li key={`${allergy.substance}-${allergy.category}`}>
                  <span className="font-medium">{allergy.substance}</span>{" "}
                  <span className="text-muted-foreground text-sm">
                    {t(`records.allergies.category.${allergy.category}`)}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {summary.familyHistory.length ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("records.family.cardTitle")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul
              className="space-y-2"
              data-slot="profile-summary-family-history"
            >
              {summary.familyHistory.map((entry) => (
                <li key={`${entry.condition}-${entry.relationship}`}>
                  <span className="font-medium">{entry.condition}</span>{" "}
                  <span className="text-muted-foreground text-sm">
                    {t(`records.family.relationship.${entry.relationship}`)}
                  </span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {summary.facts.length ? (
        <Card>
          <CardHeader>
            <CardTitle>{t("records.profileFacts.cardTitle")}</CardTitle>
          </CardHeader>
          <CardContent>
            <dl className="space-y-2" data-slot="profile-summary-facts">
              {summary.facts.map((fact) => (
                <div key={fact.label} className="flex justify-between gap-4">
                  <dt>{profileFactLabel(fact.label, t)}</dt>
                  <dd className="text-muted-foreground text-right">
                    {profileFactValue(fact.label, fact.value, t)}
                  </dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

/**
 * Nothing recorded: the page's one empty state. The capture link leads into
 * settings, which open in one's own record only, so a delegate gets the
 * title alone.
 */
export function ProfileSummaryEmpty({ canCapture }: { canCapture: boolean }) {
  const { t } = useTranslations();
  return (
    <EmptyState
      data-slot="profile-summary-empty"
      icon={<ClipboardList className="size-6" />}
      title={t("timeline.noDataYet")}
      action={
        canCapture ? (
          <Button size="sm" asChild>
            <Link href="/settings/anamnesis">
              <Plus className="size-4" />
              {t("day.captureShort")}
            </Link>
          </Button>
        ) : undefined
      }
    />
  );
}

export function ProfileSummaryPage() {
  const { t } = useTranslations();
  const { inSharedRecord } = useRecordCapabilities();
  const summary = useQuery({
    queryKey: queryKeys.profileSummary(),
    queryFn: () => apiGet<ProfileSummaryPayload>("/api/profile/summary"),
    // Drawn from several pages' records: coming back from editing one always
    // reads the summary again.
    staleTime: 0,
  });
  // The emergency card, for the guardian who holds the profile's: a
  // secondary destination, so it sits at the foot of the page.
  const footLinks = useContextLinks("/profile").map((link) => ({
    href: link.href,
    label: t(link.labelKey),
    slot: "profile-foot-link",
  }));

  return (
    // The shell owns the page frame (gutter, width, top space) and the
    // <main> landmark; this page only sets its rhythm.
    <div className="space-y-6">
      <PageHeader title={t("settings.sections.anamnesis.title")} />
      {summary.isPending ? (
        <p className="text-muted-foreground text-sm" aria-live="polite">
          {t("common.loading")}
        </p>
      ) : null}
      {summary.isError ? (
        <QueryErrorCard
          error={summary.error}
          onRetry={() => void summary.refetch()}
        />
      ) : null}
      {summary.data && hasProfileSummaryData(summary.data) ? (
        <ProfileSummary summary={summary.data} />
      ) : summary.data ? (
        <ProfileSummaryEmpty canCapture={!inSharedRecord} />
      ) : null}
      <PageFoot links={footLinks} />
    </div>
  );
}
