"use client";

import { createElement } from "react";
import { Check, CheckCircle2, Copy, XCircle } from "lucide-react";

import {
  type AdminAuditEntry,
  AuditActedBy,
  carrierShortLabel,
  iconForAuthProvider,
  isFailedAuthAction,
  providerForAction,
} from "./_shared";

/**
 * One audit row. Every row opens its detail, whatever its action: the
 * details column is where a refusal names its reason (`details.reason`).
 * Hook-free, so a test can walk the elements it returns.
 */
export function LoginOverviewRow({
  entry,
  striped,
  labels,
  copied,
  onCopyIp,
  onOpen,
}: {
  entry: AdminAuditEntry;
  striped: boolean;
  labels: {
    action: string;
    provider: string;
    timestamp: string;
    unknownUser: string;
    copyIp: string;
    viewDetails: string;
  };
  copied: boolean;
  onCopyIp: (id: string, ip: string) => void;
  onOpen: (entry: AdminAuditEntry) => void;
}) {
  const isFailed = isFailedAuthAction(entry.action);
  // Picked from a fixed map of icons, not made here; `createElement` says so.
  const providerIcon = createElement(
    iconForAuthProvider(providerForAction(entry.action)),
    { className: "h-3.5 w-3.5" },
  );
  const ip = entry.ipAddress;
  return (
    <tr
      data-slot="login-overview-row"
      className={`${striped ? "bg-muted/30" : ""} hover:bg-muted cursor-pointer`}
      // Pointer convenience; the action cell's button is the keyboard
      // control.
      onClick={() => onOpen(entry)}
    >
      <td className="px-2 py-2">
        {isFailed ? (
          <XCircle className="text-destructive h-4 w-4" />
        ) : (
          <CheckCircle2 className="text-success h-4 w-4" />
        )}
      </td>
      <td
        className={`px-2 py-2 font-medium ${isFailed ? "text-destructive" : ""}`}
      >
        {entry.user?.username ?? labels.unknownUser}
        <AuditActedBy
          actor={entry.actor}
          className="block text-xs font-normal"
        />
      </td>
      <td
        className={`px-2 py-2 text-xs ${isFailed ? "text-destructive" : "text-muted-foreground"}`}
      >
        <button
          type="button"
          data-slot="login-overview-open"
          onClick={(event) => {
            event.stopPropagation();
            onOpen(entry);
          }}
          className="focus-visible:ring-ring rounded text-left underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:outline-none"
          aria-label={labels.viewDetails}
        >
          {labels.action}
        </button>
      </td>
      <td className="text-muted-foreground px-2 py-2 text-xs">
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="contents">
            {providerIcon}
          </span>
          {labels.provider}
        </span>
      </td>
      <td className="text-muted-foreground px-2 py-2 font-mono text-xs">
        {ip ? (
          <IpCopyButton
            ip={ip}
            copied={copied}
            label={labels.copyIp}
            onCopy={() => onCopyIp(entry.id, ip)}
          />
        ) : (
          "—"
        )}
      </td>
      <td className="text-muted-foreground px-2 py-2 text-xs">
        {entry.location ?? "—"}
      </td>
      {/*
          v1.25.8 — carrier / network operator in its own column. Known
          DACH operators fold to a short label ("Telekom", "Vodafone",
          "1&1", "O2"); unknown ones show the raw operator string the
          provider returned.
        */}
      <td
        className="text-muted-foreground px-2 py-2 text-xs"
        data-slot="login-overview-carrier"
      >
        {entry.carrier ? carrierShortLabel(entry.carrier) : "—"}
      </td>
      <td className="text-muted-foreground px-2 py-2 text-right text-xs whitespace-nowrap">
        {labels.timestamp}
      </td>
    </tr>
  );
}

/**
 * One login row's IP address, a button that copies it. Named by the address
 * it shows with the action added for screen readers, so the accessible name
 * contains the visible text (WCAG 2.5.3).
 */
function IpCopyButton({
  ip,
  copied,
  label,
  onCopy,
}: {
  ip: string;
  copied: boolean;
  label: string;
  onCopy: () => void;
}) {
  return (
    <button
      type="button"
      onClick={(event) => {
        // The row opens its detail on click; copying is not opening.
        event.stopPropagation();
        onCopy();
      }}
      title={ip}
      data-slot="login-overview-ip"
      className="hover:text-foreground focus-visible:ring-ring inline-flex max-w-[10rem] items-center gap-1 rounded font-mono focus-visible:ring-2 focus-visible:outline-none"
    >
      <span className="sr-only">{label}</span>
      <span className="truncate">{ip}</span>
      {copied ? (
        <Check className="text-success h-3 w-3 shrink-0" aria-hidden="true" />
      ) : (
        <Copy className="h-3 w-3 shrink-0 opacity-60" aria-hidden="true" />
      )}
    </button>
  );
}
