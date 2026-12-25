"use client";

/**
 * What the pairing sheet shows of a minted code: the QR code to scan from
 * another screen, and the server address and the code as text, for the two
 * fields the app offers when the phone itself is the only screen.
 */
import { CopyValueBox } from "@/components/settings/copy-value-button";
import { useFormatters, useTranslations } from "@/lib/i18n/context";

export interface Pairing {
  code: string;
  expiresAt: string;
  link: string;
  /** The link as an SVG data URL, drawn in the browser. */
  qr: string;
}

export function HealthConnectPairingDetails({ pairing }: { pairing: Pairing }) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  // The address the QR code carries, which need not be this page's own.
  const server = new URL(pairing.link).searchParams.get("server") ?? "";
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- a data URL drawn here, nothing to optimise */}
      <img
        src={pairing.qr}
        alt={t("settings.healthConnectApp.qrAlt")}
        data-testid="health-connect-app-qr"
        className="bg-background size-56 rounded-lg"
      />
      <p className="text-muted-foreground text-sm">
        {t("settings.healthConnectApp.validUntil", {
          time: fmt.time(pairing.expiresAt),
        })}
      </p>
      <div className="w-full space-y-3">
        <div className="space-y-1">
          <p className="text-sm font-medium">
            {t("settings.healthConnectApp.serverAddress")}
          </p>
          <CopyValueBox
            value={server}
            copyLabel={t("settings.healthConnectApp.copyServerAddress")}
            testId="health-connect-app-server"
            copyTestId="health-connect-app-server-copy"
          />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium">
            {t("settings.healthConnectApp.code")}
          </p>
          <CopyValueBox
            value={pairing.code}
            copyLabel={t("settings.healthConnectApp.copyCode")}
            testId="health-connect-app-code"
            copyTestId="health-connect-app-code-copy"
          >
            {/* Groups by margin, not by spaces: a selection copies the code. */}
            {(pairing.code.match(/.{1,4}/g) ?? []).map((group, index) => (
              <span key={index} className="mr-2 inline-block">
                {group}
              </span>
            ))}
          </CopyValueBox>
        </div>
      </div>
    </>
  );
}
