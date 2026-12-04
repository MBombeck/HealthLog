"use client";

import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { accountLabel } from "@/lib/sharing/account-access-view";
import type { GrantRow, GrantState } from "@/lib/queries/use-account-grants";

/**
 * v1.36.0 — one grant, from either side.
 *
 * The row's whole job is to say what a person can see and since when, without
 * anybody having to read a timestamp and work out the answer. Two rules shape
 * it:
 *
 *   * **The state comes from the server.** `state` is resolved by the same
 *     function the request resolver's predicate is built on. The row renders
 *     it; it never compares `expiresAt` to the clock, because a panel that
 *     said ACTIVE about a grant the server had stopped honouring would be a
 *     second opinion about somebody's access to a health record.
 *   * **Ended rows stay.** A revoked grant is not gone from the list — the row
 *     IS the consent record, and "who had access, from when to when, and who
 *     ended it" is the question the panel exists to answer. It renders muted
 *     with its end named, rather than disappearing as though it never was.
 *
 * The person's name is `text-foreground` (it is the content); every date,
 * level and last-used note is `text-muted-foreground` (they are meta). The
 * status badge carries meaning rather than decoration, so it uses the semantic
 * tokens: active is `success`, an unanswered invitation is `warning`, an ended
 * one is neutral.
 */

const STATE_VARIANT: Record<
  GrantState,
  "default" | "secondary" | "destructive" | "outline"
> = {
  ACTIVE: "default",
  PENDING: "secondary",
  EXPIRED: "outline",
  REVOKED: "outline",
};

/** The body of a card of grant rows, under its header row. */
export const GRANT_CARD_BODY = "border-border/70 border-t";

export function GrantRowItem({
  grant,
  /** What ended it reads differently depending on who is looking. */
  side,
  actions,
  notice,
}: {
  grant: GrantRow;
  side: "given" | "received";
  actions?: ReactNode;
  /**
   * Something the person has to read before they act on this row, rendered in
   * the content column rather than beside the button: consent copy is content
   * (ui-standards.md §3), and a sentence squeezed into the action column would
   * wrap into a stripe nobody reads.
   */
  notice?: ReactNode;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();

  const ended = grant.state === "REVOKED" || grant.state === "EXPIRED";

  // Every date the grant carries, each with its name. The row shows the one
  // that answers this state's question (is it answered, is it used, when did
  // it end); the full record is the line's tooltip.
  const on = (label: string, iso: string) =>
    `${label} ${fmt.date(new Date(iso))}`;
  const invited = on(t("recordSharing.row.invited"), grant.invitedAt);
  const accepted = grant.acceptedAt
    ? on(t("recordSharing.row.accepted"), grant.acceptedAt)
    : null;
  const expires =
    grant.expiresAt && !ended
      ? on(t("recordSharing.row.expires"), grant.expiresAt)
      : null;
  // Absence reads as absence: a grant that has never been exercised says so.
  const lastUsed =
    grant.state === "ACTIVE"
      ? grant.lastUsedAt
        ? on(t("recordSharing.row.lastUsed"), grant.lastUsedAt)
        : `${t("recordSharing.row.lastUsed")} ${t("recordSharing.row.neverUsed")}`
      : null;
  const endedOn = grant.revokedAt
    ? on(endedByKey(grant.revokedBy, side, t), grant.revokedAt)
    : null;
  const dates = [invited, accepted, expires, lastUsed, endedOn].filter(
    (line): line is string => line !== null,
  );
  const date = endedOn ?? expires ?? lastUsed ?? invited;

  return (
    <li
      data-slot="grant-row"
      data-grant-id={grant.id}
      data-grant-state={grant.state}
      // The level, as an attribute rather than only as a sentence: the browser
      // journey has to be able to prove that the level a person picked on the
      // invitation form is the level the server stored, and asserting on
      // viewport text would pin the copy instead of the value.
      data-grant-access={grant.access}
      // Whole record or a named set, as an attribute for the same reason: the
      // journey has to be able to prove the sections somebody ticked are the
      // sections the row carries, and asserting on a comma-joined sentence
      // would pin the copy instead of the value.
      data-grant-scope={grant.scope === null ? "record" : grant.scope.join(",")}
      className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 md:px-6"
    >
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-foreground truncate text-sm font-medium">
            {accountLabel(grant.account)}
          </span>
          <Badge variant={STATE_VARIANT[grant.state]}>
            {t(`recordSharing.state.${stateKey(grant.state)}`)}
          </Badge>
        </div>
        {/* One meta line: what the level is, what it reaches, and the one
            date that matters in this state. A row that named only the level
            would answer half of "what can this person see" for every
            narrowed grant, and the half it left out is the one the owner
            narrowed on purpose. */}
        <p className="text-muted-foreground flex flex-wrap gap-x-3 text-xs">
          <span>{t(LEVEL_KEY[grant.access])}</span>
          <span data-slot="grant-row-scope">{scopeLine(grant.scope, t)}</span>
          <span data-slot="grant-row-date" title={dates.join("\n")}>
            {date}
          </span>
        </p>
        {notice}
      </div>
      {actions && <div className="flex shrink-0 items-center">{actions}</div>}
    </li>
  );
}

function stateKey(state: GrantState): string {
  return state.toLowerCase();
}

/**
 * What the level lets somebody do, in the row's own voice.
 *
 * A total map rather than a ternary, and the reason is the bug the ternary
 * had: `access === "WRITE" ? canWrite : readOnly` called anything it did not
 * recognise read-only, so the release that added a third level would have
 * described a grant that can delete entries as one that can only look at them.
 * An unlisted level does not typecheck here.
 */
const LEVEL_KEY: Record<GrantRow["access"], string> = {
  READ: "recordSharing.row.readOnly",
  WRITE: "recordSharing.row.canWrite",
  MANAGE: "recordSharing.row.canManage",
};

/**
 * What the grant reaches: the whole record, a named set, or nothing.
 *
 * The third case is real and is not a display bug. A stored scope this build
 * cannot read resolves fail-closed to the empty set, and the server will
 * refuse every section for that grant on the next request — so the row says
 * so, rather than rendering an empty list that looks like a rendering fault
 * and reads like "everything".
 */
function scopeLine(
  scope: GrantRow["scope"],
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (scope === null) return t("recordSharing.row.entireRecord");
  if (scope.length === 0) return t("recordSharing.row.noSections");
  return t("recordSharing.row.sections", {
    sections: scope
      .map((domain) => t(`recordSharing.section.${domain}.label`))
      .join(", "),
  });
}

/**
 * "You withdrew it" versus "she handed it back" — the same column, read from
 * two sides. `revokedBy` is what makes the distinction possible; conflating
 * them would misreport an ordinary handover as a falling-out.
 */
function endedByKey(
  revokedBy: GrantRow["revokedBy"],
  side: "given" | "received",
  t: (key: string) => string,
): string {
  if (revokedBy === "GRANTOR") {
    return side === "given"
      ? t("recordSharing.row.endedByYou")
      : t("recordSharing.row.endedByOwner");
  }
  if (revokedBy === "GRANTEE") {
    return side === "given"
      ? t("recordSharing.row.handedBack")
      : t("recordSharing.row.endedByYou");
  }
  return t("recordSharing.row.ended");
}
