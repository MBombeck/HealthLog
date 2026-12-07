"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { HealthCardPage } from "@/components/health-cards/health-card-page";
import { PageAuthGate } from "@/components/ui/page-auth-gate";
import { useAuth } from "@/hooks/use-auth";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";

/**
 * The SMART Health Card page (#1437), reached from the foot of Labs and of
 * Vaccinations. Owner only, like the route behind it (`requireSelfAuth`): a
 * session inside another person's record is sent home rather than shown a
 * page that answers 403.
 */
function HealthCardRoute() {
  const { isLoading, isAuthenticated } = useAuth();
  const { inSharedRecord } = useRecordCapabilities();
  const router = useRouter();
  const from =
    useSearchParams().get("from") === "labs" ? "labs" : "vaccinations";

  useEffect(() => {
    if (isLoading) return;
    if (!isAuthenticated) router.push("/auth/login");
    else if (inSharedRecord) router.push("/");
  }, [isLoading, isAuthenticated, inSharedRecord, router]);

  if (isLoading || !isAuthenticated || inSharedRecord) return <PageAuthGate />;
  return <HealthCardPage from={from} />;
}

export default function HealthCardRoutePage() {
  return (
    <Suspense fallback={<PageAuthGate />}>
      <HealthCardRoute />
    </Suspense>
  );
}
