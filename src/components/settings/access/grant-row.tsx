"use client";

import { useState, type ReactNode } from "react";
import { ReceiptText } from "lucide-react";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { RowMenu } from "@/components/ui/row-menu";
import { RowValue } from "@/components/ui/row-value";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { accountLabel } from "@/lib/sharing/account-access-view";
import type { GrantRow } from "@/lib/queries/use-account-grants";

/**
 * One grant, from either side: the name, the level, and the one fact that
 * matters in this state. Everything else the grant carries (what it reaches,
 * every date) is one tap away in {@link GrantDetails}, behind the row's menu.
 *
 * `state` is resolved by the server, by the same function the request
 * resolver's predicate is built on. The row renders it and never compares
 * `expiresAt` to the clock: that would be a second opinion about somebody's
 * access to a health record.
 *
 * An ended grant leaves the list of people who have access and stays in the
 * history (`access-history.tsx`): the row is the consent record.
 */

type Side = "given" | "received";
type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/** The body of a card of grant rows, under its header row. */
export const GRANT_CARD_BODY = "border-border/70 border-t";

/** Has access now, or has been offered it and not answered yet. */
export function isOpenGrant(grant: GrantRow): boolean {
  return grant.state === "ACTIVE" || grant.state === "PENDING";
}

/** What browser journeys read off a grant's row, whichever list it stands in. */
function grantRowData(grant: GrantRow) {
  return {
    "data-slot": "grant-row",
    "data-grant-id": grant.id,
    "data-grant-state": grant.state,
    // The level and the sections as attributes: a journey has to prove that
    // what somebody picked on the form is what the server stored, and viewport
    // text would pin the copy instead of the value.
    "data-grant-access": grant.access,
    "data-grant-scope": grant.scope === null ? "record" : grant.scope.join(","),
  };
}

export function GrantRowItem({
  grant,
  side,
  actions,
  menu,
  remove,
  decision,
  failure,
}: {
  grant: GrantRow;
  side: Side;
  /** The row's one button, beside its menu. */
  actions?: ReactNode;
  /** `data-testid` stem of the row's menu; without it the row has no menu. */
  menu?: string;
  /** The way to end this grant, last in the menu. */
  remove?: React.ComponentProps<typeof RowMenu>["remove"];
  /** What an unanswered invitation asks: its consent and its two answers. */
  decision?: ReactNode;
  /** What a refused act on this row says. */
  failure?: ReactNode;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const [details, setDetails] = useState(false);
  const name = accountLabel(grant.account);

  return (
    <li {...grantRowData(grant)} className="space-y-2 px-4 py-2 md:px-6">
      <div className="flex min-h-10 items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{name}</p>
          <p className="text-muted-foreground flex flex-wrap gap-x-3 text-xs">
            <span>{t(LEVEL_KEY[grant.access])}</span>
            <span data-slot="grant-row-fact">
              {rowFact(grant, side, t, (iso) => fmt.date(new Date(iso)))}
            </span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {actions}
          {menu ? (
            <RowMenu
              label={t("settings.tokenList.menuLabel", { name })}
              slot={menu}
              remove={remove}
            >
              <DropdownMenuItem
                data-slot="grant-details-open"
                onSelect={() => setDetails(true)}
              >
                <ReceiptText aria-hidden="true" />
                {t("recordSharing.row.details")}
              </DropdownMenuItem>
            </RowMenu>
          ) : null}
        </div>
      </div>
      {decision}
      {failure}
      <ResponsiveSheet open={details} onOpenChange={setDetails} title={name}>
        <GrantDetails grant={grant} side={side} />
      </ResponsiveSheet>
    </li>
  );
}

/** Everything one grant says: the level, what it reaches, every date. */
export function GrantDetails({ grant, side }: { grant: GrantRow; side: Side }) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  return (
    <div data-slot="grant-details" data-surface="sheet">
      <SettingRows>
        <SettingRow
          label={t(LEVEL_KEY[grant.access])}
          meta={side === "given" ? t(CAPABILITY_KEY[grant.access]) : undefined}
        />
        <SettingRow label={scopeLine(grant.scope, t)} />
        {grantDates(grant, side, t).map(({ label, iso }) => (
          <SettingRow
            key={label}
            label={label}
            trailing={
              <RowValue>
                {iso
                  ? fmt.date(new Date(iso))
                  : t("recordSharing.row.neverUsed")}
              </RowValue>
            }
          />
        ))}
      </SettingRows>
    </div>
  );
}

/** An ended grant in the history: the whole record of it, nothing to press. */
export function GrantHistoryRow({
  grant,
  side,
}: {
  grant: GrantRow;
  side: Side;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  return (
    <li {...grantRowData(grant)} className="py-2">
      <p className="truncate text-sm font-medium">
        {accountLabel(grant.account)}
      </p>
      <p className="text-muted-foreground flex flex-wrap gap-x-3 text-xs">
        <span>{t(LEVEL_KEY[grant.access])}</span>
        <span>{scopeLine(grant.scope, t)}</span>
      </p>
      <p className="text-muted-foreground flex flex-wrap gap-x-3 text-xs">
        {grantDates(grant, side, t).map(({ label, iso }) =>
          iso ? (
            <span key={label}>{`${label} ${fmt.date(new Date(iso))}`}</span>
          ) : null,
        )}
      </p>
    </li>
  );
}

/**
 * The one fact beside the level. An invitation somebody has to answer names
 * what it covers, because that is what they are deciding on; one that was sent
 * says when. An active grant names its limits first (sections, an end date)
 * and otherwise when it was last used.
 */
function rowFact(
  grant: GrantRow,
  side: Side,
  t: Translate,
  date: (iso: string) => string,
): string {
  if (grant.state === "PENDING") {
    return side === "received"
      ? scopeLine(grant.scope, t)
      : `${t("recordSharing.row.invited")} ${date(grant.invitedAt)}`;
  }
  if (grant.scope !== null) return scopeLine(grant.scope, t);
  if (grant.expiresAt) {
    return `${t("recordSharing.row.expires")} ${date(grant.expiresAt)}`;
  }
  return `${t("recordSharing.row.lastUsed")} ${
    grant.lastUsedAt ? date(grant.lastUsedAt) : t("recordSharing.row.neverUsed")
  }`;
}

/** Every date the grant carries, in order. A null date reads as "never". */
function grantDates(
  grant: GrantRow,
  side: Side,
  t: Translate,
): { label: string; iso: string | null }[] {
  const dates: { label: string; iso: string | null }[] = [
    { label: t("recordSharing.row.invited"), iso: grant.invitedAt },
  ];
  if (grant.acceptedAt) {
    dates.push({
      label: t("recordSharing.row.accepted"),
      iso: grant.acceptedAt,
    });
  }
  // Absence reads as absence: a grant that was never exercised says so.
  if (grant.state === "ACTIVE" || grant.lastUsedAt) {
    dates.push({
      label: t("recordSharing.row.lastUsed"),
      iso: grant.lastUsedAt,
    });
  }
  if (grant.expiresAt && !grant.revokedAt) {
    dates.push({
      label:
        grant.state === "EXPIRED"
          ? t("recordSharing.row.expired")
          : t("recordSharing.row.expires"),
      iso: grant.expiresAt,
    });
  }
  if (grant.revokedAt) {
    dates.push({
      label: endedBy(grant, side, t),
      iso: grant.revokedAt,
    });
  }
  return dates;
}

/**
 * The level, in the words the invitation offered it in.
 *
 * A total map rather than a ternary: `access === "WRITE" ? … : readOnly` once
 * called a grant that can delete entries read-only. An unlisted level does
 * not typecheck here.
 */
const LEVEL_KEY: Record<GrantRow["access"], string> = {
  READ: "recordSharing.invite.accessReadLabel",
  WRITE: "recordSharing.invite.accessWriteLabel",
  MANAGE: "recordSharing.invite.accessManageLabel",
};

const CAPABILITY_KEY: Record<GrantRow["access"], string> = {
  READ: "recordSharing.invite.accessReadCapability",
  WRITE: "recordSharing.invite.accessWriteCapability",
  MANAGE: "recordSharing.invite.accessManageCapability",
};

/**
 * What the grant reaches: the whole record, a named set, or nothing.
 *
 * The third case is real: a stored scope this build cannot read resolves
 * fail-closed to the empty set, and the server refuses every section for that
 * grant, so the row says so instead of an empty list that reads like
 * "everything".
 */
function scopeLine(scope: GrantRow["scope"], t: Translate): string {
  if (scope === null) return t("recordSharing.row.entireRecord");
  if (scope.length === 0) return t("recordSharing.row.noSections");
  return t("recordSharing.row.sections", {
    sections: scope
      .map((domain) => t(`recordSharing.section.${domain}.label`))
      .join(", "),
  });
}

/**
 * "You ended it" versus "handed back": the same column, read from two sides.
 * Conflating them would misreport an ordinary handover as a falling-out.
 */
function endedBy(
  { revokedBy, acceptedAt }: GrantRow,
  side: Side,
  t: Translate,
): string {
  if (revokedBy === "GRANTOR") {
    return side === "given"
      ? t("recordSharing.row.endedByYou")
      : t("recordSharing.row.endedByOwner");
  }
  if (revokedBy === "GRANTEE") {
    // Handed back before it was ever accepted: an invitation turned down.
    if (!acceptedAt) return t("recordSharing.row.declined");
    return side === "given"
      ? t("recordSharing.row.handedBack")
      : t("recordSharing.row.endedByYou");
  }
  return t("recordSharing.row.ended");
}
