import { describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * Every login overview row opens its detail, a refused Bearer token's row
 * included. The table had no detail at all, so the one place a refusal names
 * its reason (`details.reason`) could only be read from the CSV export.
 *
 * `LoginOverviewRow` is hook-free and is called as a plain function here, so
 * the test presses the handlers the row really attaches, the row's own click
 * and the action cell's button, and checks what they open. Then the detail
 * sheet is rendered with that row and has to show the reason.
 */

// `ResponsiveSheet` renders through a Radix portal, which server rendering
// does not materialise; a passthrough shows what the sheet would hold.
vi.mock("@/components/ui/responsive-sheet", () => ({
  ResponsiveSheet: ({
    open,
    title,
    children,
  }: {
    open: boolean;
    title: ReactNode;
    children: ReactNode;
  }) =>
    open ? (
      <div data-slot="mock-sheet">
        <h2>{title}</h2>
        {children}
      </div>
    ) : null,
}));

import type { AdminAuditEntry } from "../_shared";

const { LoginOverviewRow } = await import("../login-overview-row");
const { LogDetailSheet, parseAuditDetails } =
  await import("../log-detail-sheet");

const BEARER_FAILURE: AdminAuditEntry = {
  id: "a1",
  action: "auth.bearer.failure",
  ipAddress: "203.0.113.7",
  location: null,
  asn: null,
  carrier: null,
  details: JSON.stringify({ reason: "revoked" }),
  createdAt: "2026-12-07T10:00:00.000Z",
  user: { id: "u1", username: "someone" },
  actor: null,
};

const LABELS = {
  action: "Token sign-in failed",
  provider: "Token",
  timestamp: "7 Dec 2026, 11:00",
  unknownUser: "Unknown",
  copyIp: "Copy IP",
  viewDetails: "View details for Token sign-in failed",
};

function walk(node: ReactNode, out: ReactElement[] = []): ReactElement[] {
  if (Array.isArray(node)) {
    for (const n of node) walk(n, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  out.push(node);
  walk((node.props as { children?: ReactNode }).children, out);
  return out;
}

function row(onOpen: (entry: AdminAuditEntry) => void, onCopy = vi.fn()) {
  return LoginOverviewRow({
    entry: BEARER_FAILURE,
    striped: false,
    labels: LABELS,
    copied: false,
    onCopyIp: onCopy,
    onOpen,
  });
}

type Clickable = { onClick?: (event: { stopPropagation(): void }) => void };

describe("login overview row detail", () => {
  it("opens a refused Bearer token's row on a click anywhere on it", () => {
    const onOpen = vi.fn();
    const tr = row(onOpen);
    expect(tr.type).toBe("tr");
    (tr.props as Clickable).onClick?.({ stopPropagation: vi.fn() });
    expect(onOpen).toHaveBeenCalledWith(BEARER_FAILURE);
  });

  it("opens it from the keyboard through the action cell's button", () => {
    const onOpen = vi.fn();
    const button = walk(row(onOpen)).find(
      (el) =>
        el.type === "button" &&
        (el.props as Record<string, unknown>)["data-slot"] ===
          "login-overview-open",
    );
    expect(button).toBeDefined();
    expect((button?.props as Record<string, unknown>)["aria-label"]).toBe(
      LABELS.viewDetails,
    );
    const stop = vi.fn();
    (button?.props as Clickable).onClick?.({ stopPropagation: stop });
    expect(onOpen).toHaveBeenCalledWith(BEARER_FAILURE);
    // Once, not again through the row.
    expect(stop).toHaveBeenCalled();
  });

  it("shows the refusal's reason in the detail", () => {
    const html = renderToStaticMarkup(
      <LogDetailSheet
        title={LABELS.action}
        value={{
          ...BEARER_FAILURE,
          details: parseAuditDetails(BEARER_FAILURE.details),
        }}
        onClose={vi.fn()}
      />,
    );
    expect(html).toContain("mock-sheet");
    expect(html).toContain("&quot;reason&quot;: &quot;revoked&quot;");
    expect(html).toContain("auth.bearer.failure");
  });

  it("renders nothing while no row is open", () => {
    const html = renderToStaticMarkup(
      <LogDetailSheet title="" value={null} onClose={vi.fn()} />,
    );
    expect(html).toBe("");
  });

  it("keeps a details value that is not JSON as text", () => {
    expect(parseAuditDetails("plain")).toBe("plain");
    expect(parseAuditDetails(null)).toBeNull();
  });
});
