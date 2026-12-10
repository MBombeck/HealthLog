"use client";

import type { ReactNode } from "react";

import { ResponsiveSheet } from "@/components/ui/responsive-sheet";

/**
 * The detail of one log row (an app log event, an audit row) as formatted
 * JSON. One surface for every admin log, built on `ResponsiveSheet`, whose
 * body is the scroll port: a long entry scrolls instead of being cut off at
 * the dialog's height, and a phone gets a bottom sheet like every other
 * detail.
 */
export function LogDetailSheet({
  title,
  value,
  onClose,
}: {
  title: ReactNode;
  /** The row to show; `null` closes the sheet. */
  value: unknown;
  onClose: () => void;
}) {
  return (
    <ResponsiveSheet
      open={value !== null}
      onOpenChange={(open) => !open && onClose()}
      title={title}
      contentWidth="2xl"
    >
      {value !== null ? (
        <pre
          data-slot="log-detail-json"
          className="bg-muted text-foreground rounded-md p-3 font-mono text-xs break-words whitespace-pre-wrap"
        >
          {JSON.stringify(value, null, 2)}
        </pre>
      ) : null}
    </ResponsiveSheet>
  );
}

/**
 * An audit row's `details` column is a JSON-encoded string. Parsed, it reads
 * as part of the row in the detail; a value that is not JSON stays as text.
 */
export function parseAuditDetails(details: string | null): unknown {
  if (details === null) return null;
  try {
    return JSON.parse(details) as unknown;
  } catch {
    return details;
  }
}
