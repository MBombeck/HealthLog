"use client";

/**
 * Notice for an anonymous page that is about to get a cookie it cannot keep
 * (#1097): sign-in, the owner setup, registration, a profile's claim.
 *
 * `blocked`: the server sets its sign-in cookie only over https:// and this
 * page is plain http:// on a network address. The browser would drop the
 * cookie, so the sign-in controls are disabled and the two operator fixes are
 * named. `soft`: the same on localhost, where most browsers accept the cookie;
 * the form stays usable.
 */

import { useSyncExternalStore } from "react";
import { TriangleAlert } from "lucide-react";
import { useRegistrationStatus } from "@/hooks/use-registration-status";
import { useTranslations } from "@/lib/i18n/context";
import {
  transportVerdict,
  type ClientTransport,
  type TransportVerdict,
} from "@/lib/auth/client-transport";
import { Notice } from "@/components/ui/notice";

const noopSubscribe = () => () => {};

/**
 * The page's transport, read after hydration only (the server render has no
 * `location`), so the first client render matches the server HTML.
 */
export function useClientTransport(): ClientTransport | undefined {
  const raw = useSyncExternalStore(
    noopSubscribe,
    () => `${window.location.protocol}//${window.location.host}`,
    () => null,
  );
  if (!raw) return undefined;
  const [scheme, host] = raw.split("//");
  return { protocol: scheme === "https:" ? "https" : "http", host };
}

/** Whether a cookie set on this page can stick, from the server's word on it. */
export function useTransportVerdict(): TransportVerdict {
  const transport = useClientTransport();
  const { data } = useRegistrationStatus();
  return transportVerdict(data?.sessionCookieSecure === true, transport);
}

export function InsecureTransportBanner({
  verdict,
}: {
  verdict: TransportVerdict;
}) {
  const { t } = useTranslations();
  if (verdict === "ok") return null;
  if (verdict === "soft") {
    return (
      <p
        data-testid="insecure-transport-note"
        className="text-muted-foreground rounded-lg border p-3 text-xs"
      >
        {t("auth.insecureTransport.localhostNote")}
      </p>
    );
  }
  return (
    <Notice
      icon={TriangleAlert}
      tone="warning"
      role="alert"
      data-testid="insecure-transport-banner"
      title={t("auth.insecureTransport.title")}
    >
      <p>{t("auth.insecureTransport.body")}</p>
      <ul className="list-disc space-y-1 ps-5">
        <li>{t("auth.insecureTransport.fixLan")}</li>
        <li>{t("auth.insecureTransport.fixHttps")}</li>
      </ul>
    </Notice>
  );
}
