"use client";

/**
 * v1.18.1 — per-biomarker detail page (`/labs/[biomarkerId]`).
 *
 * Owns auth + the back link and hands the marker id to
 * `<LabBiomarkerDetail>`, which carries the heading, the dashboard-style
 * chart with the reference band, and the editable reading history.
 */
import { use, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { PageAuthGate } from "@/components/ui/page-auth-gate";

import { LabBiomarkerDetail } from "@/components/labs/lab-biomarker-detail";
import { labListHref } from "@/components/labs/lab-list-filters";
import { BackLink } from "@/components/ui/back-link";
import { useAuth } from "@/hooks/use-auth";
import { useMounted } from "@/hooks/use-mounted";
import { useTranslations } from "@/lib/i18n/context";

export default function LabBiomarkerDetailPage({
  params,
}: {
  params: Promise<{ biomarkerId: string }>;
}) {
  const { biomarkerId } = use(params);
  const { isAuthenticated, isLoading } = useAuth();
  const mounted = useMounted();
  const router = useRouter();
  // The list's filters, carried in from its row link, so "back" returns to
  // the list as it was left rather than to an unfiltered one.
  const backHref = labListHref(useSearchParams().get("list"));
  const { t } = useTranslations();

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      router.push("/auth/login");
    }
  }, [isLoading, isAuthenticated, router]);

  if (!mounted || isLoading) {
    return <PageAuthGate label={t("common.loading")} />;
  }

  return (
    <div className="space-y-6">
      <BackLink href={backHref} label={t("labs.backToLabs")} />
      <LabBiomarkerDetail biomarkerId={biomarkerId} />
    </div>
  );
}
