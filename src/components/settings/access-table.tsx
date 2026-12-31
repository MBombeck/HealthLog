"use client";

/**
 * The one list for access handed out: API tokens, MCP tokens, connected
 * assistants, share links and the admin token overview.
 *
 * The anatomy is the Settings > API & tokens table: name, what it grants as a
 * chip, a date, when it was last used (or why it no longer works), and a
 * "..." menu (`RowMenu`) whose revoke asks through `ConfirmDialog`. Closed
 * entries sit behind one muted toggle.
 *
 * The columns follow the card's own width, not the window's: a sidebar takes
 * room no breakpoint knows about. Below 42rem both date columns are hidden and
 * the lines under the name carry the row's `phoneMeta`, or its `meta` when it
 * names none (a token shows both dates, a share link when it ends). There the
 * name wraps instead of being cut: a phone has no hover title to read the rest
 * from. The owner stands under the name until 50rem; as a column it would
 * leave the name 40 px.
 *
 * Where a token stands comes from the server (`state`, `src/lib/auth/
 * token-state.ts`); no list compares `expiresAt` with the device clock.
 */

import { useId, useState, type ReactNode } from "react";

import { InlineAction } from "@/components/ui/inline-action";
import { TagChip } from "@/components/ui/tag-chip";
import type { TokenState } from "@/lib/auth/token-state";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

type Translate = ReturnType<typeof useTranslations>["t"];

/** One short word per scope, in the order a token's chips stand. */
export const SCOPE_LABEL_KEY: ReadonlyArray<readonly [string, string]> = [
  ["*", "settings.tokenList.scope.all"],
  ["measurements:write", "settings.tokenList.scope.measurements"],
  ["workouts:write", "settings.tokenList.scope.workouts"],
  ["documents:write", "settings.tokenList.scope.documents"],
  ["health-connect:write", "measurements.sourceHealthConnect"],
  ["environment:home:activate", "settings.tokenList.scope.homes"],
  ["medication:ingest", "settings.tokenList.scope.medication"],
  ["health:write", "settings.tokenList.scope.mcpWrite"],
  ["health:read", "settings.tokenList.scope.mcpRead"],
  ["fhir:read", "settings.tokenList.scope.fhir"],
  ["profile:read", "settings.tokenList.scope.profile"],
];

/**
 * What a token may do, one chip per scope and never a raw identifier: a token
 * that reads and writes says both. Full access already covers the rest.
 */
export function ScopeChips({
  permissions,
}: {
  permissions: readonly string[];
}) {
  const { t } = useTranslations();
  const held = permissions.includes("*") ? ["*"] : permissions;
  const labels = SCOPE_LABEL_KEY.filter(([scope]) => held.includes(scope));
  if (labels.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {labels.map(([scope, key]) => (
        <TagChip key={scope}>{t(key)}</TagChip>
      ))}
    </span>
  );
}

/**
 * The last column: when it was last used, or the reason it no longer works.
 */
export function accessMeta(
  state: TokenState,
  lastUsedAt: string | null,
  t: Translate,
  instant: (iso: string) => string,
): string {
  if (state === "revoked") return t("settings.tokenList.revoked");
  if (state === "expired") return t("settings.tokenExpired");
  return lastUsedAt ? instant(lastUsedAt) : t("settings.tokenNeverUsed");
}

/**
 * A token's two dates for the table, and the same two for a phone, where the
 * columns and their headings are hidden and each value names itself. A token
 * says under its last use when it ends, or that it does not.
 */
export function tokenDates(
  token: {
    state: TokenState;
    lastUsedAt: string | null;
    /** Absent for a connected assistant, whose list names no end. */
    expiresAt?: string | null;
    createdAt: string;
  },
  t: Translate,
  formatDate: (iso: string) => string,
  instant: (iso: string) => string,
): Pick<AccessRow, "date" | "meta" | "metaDetail" | "phoneMeta"> {
  const date = formatDate(token.createdAt);
  const meta = accessMeta(token.state, token.lastUsedAt, t, instant);
  return {
    date,
    meta,
    metaDetail:
      token.state !== "active" || token.expiresAt === undefined
        ? undefined
        : token.expiresAt === null
          ? t("settings.tokenList.noExpiry")
          : t("settings.tokenList.validUntil", {
              date: formatDate(token.expiresAt),
            }),
    phoneMeta: [
      token.state === "active"
        ? `${t("settings.tokenTableLastUsed")}: ${meta}`
        : meta,
      `${t("settings.tokenTableCreated")}: ${date}`,
    ],
  };
}

export interface AccessRow {
  id: string;
  name: string;
  /** The admin overview names whose token it is. */
  owner?: string;
  /** What it grants: one `TagChip` (or a few for a share link). */
  access: ReactNode;
  /** The date column (created, or a share link's end). */
  date: string;
  /** Last used, or why it no longer works. */
  meta: string;
  /** A second line under it (how often a link was opened, a token's end). */
  metaDetail?: string;
  /** The lines under the name on a phone; `meta` when absent. */
  phoneMeta?: readonly string[];
  /** Revoked (or, for a share link, ended): dimmed, behind the toggle. */
  closed: boolean;
  menu?: ReactNode;
}

export interface AccessColumns {
  owner?: string;
  name: string;
  access: string;
  date: string;
  meta: string;
  actions: string;
}

/** The token columns, the same words on every token list. */
export function tokenColumns(t: Translate): AccessColumns {
  return {
    name: t("settings.tokenTableName"),
    access: t("settings.tokenList.scopeColumn"),
    date: t("settings.tokenTableCreated"),
    meta: t("settings.tokenTableLastUsed"),
    actions: t("settings.tokenTableActions"),
  };
}

export function AccessTable({
  rows,
  caption,
  columns,
  showClosedLabel,
  hideClosedLabel,
  testId,
  rowTestId,
  toggleTestId,
}: {
  rows: readonly AccessRow[];
  caption: string;
  columns: AccessColumns;
  /** Only a list that can hold closed entries needs the toggle words. */
  showClosedLabel?: (count: number) => string;
  hideClosedLabel?: string;
  testId: string;
  rowTestId: string;
  toggleTestId?: string;
}) {
  const [showClosed, setShowClosed] = useState(false);
  const captionId = useId();
  const open = rows.filter((row) => !row.closed);
  const closed = rows.filter((row) => row.closed);
  const visible = showClosed ? [...open, ...closed] : open;
  const hasMenu = rows.some((row) => row.menu);

  return (
    <div
      className="@container/access border-t"
      role="region"
      aria-labelledby={captionId}
      data-testid={testId}
    >
      {visible.length > 0 ? (
        <table className="w-full text-sm @min-[42rem]/access:table-fixed">
          <caption id={captionId} className="sr-only">
            {caption}
          </caption>
          <thead className="@max-[42rem]/access:sr-only">
            <tr className="text-muted-foreground border-b text-xs">
              {columns.owner ? (
                <th
                  scope="col"
                  className="hidden w-32 py-2 pl-6 text-left font-medium @min-[50rem]/access:table-cell"
                >
                  {columns.owner}
                </th>
              ) : null}
              <th
                scope="col"
                className={cn(
                  "px-4 py-2 text-left font-medium",
                  "md:pl-6",
                  columns.owner && "@min-[50rem]/access:pl-2",
                )}
              >
                {columns.name}
              </th>
              <th
                scope="col"
                className="w-28 px-2 py-2 text-left font-medium @min-[42rem]/access:w-36"
              >
                {columns.access}
              </th>
              <th
                scope="col"
                className="hidden w-36 px-2 py-2 text-left font-medium @min-[42rem]/access:table-cell"
              >
                {columns.date}
              </th>
              <th
                scope="col"
                className="hidden w-44 px-2 py-2 text-left font-medium @min-[42rem]/access:table-cell"
              >
                {columns.meta}
              </th>
              <th
                scope="col"
                className={cn("py-2 pr-4 md:pr-6", hasMenu ? "w-14" : "w-2")}
              >
                <span className="sr-only">{columns.actions}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr
                key={row.id}
                className={cn(
                  "border-b last:border-b-0",
                  row.closed && "opacity-60",
                )}
                aria-disabled={row.closed || undefined}
                data-testid={rowTestId}
              >
                {columns.owner ? (
                  <td className="hidden truncate py-3 pl-6 @min-[50rem]/access:table-cell">
                    {row.owner}
                  </td>
                ) : null}
                <th
                  scope="row"
                  className={cn(
                    "w-full max-w-0 px-4 py-3 text-left font-medium @min-[42rem]/access:w-auto @min-[42rem]/access:max-w-none",
                    "md:pl-6",
                    columns.owner && "@min-[50rem]/access:pl-2",
                  )}
                >
                  <span
                    className="block break-words @min-[42rem]/access:truncate"
                    title={row.name}
                  >
                    {row.name}
                  </span>
                  {row.owner ? (
                    <span className="text-muted-foreground block font-normal break-words @min-[42rem]/access:truncate @min-[50rem]/access:hidden">
                      {row.owner}
                    </span>
                  ) : null}
                  <span className="text-muted-foreground block font-normal break-words @min-[42rem]/access:hidden">
                    {[...(row.phoneMeta ?? [row.meta]), row.metaDetail]
                      .filter(Boolean)
                      .map((line) => (
                        <span key={line} className="block">
                          {line}
                        </span>
                      ))}
                  </span>
                </th>
                <td className="px-2 py-3 whitespace-nowrap">{row.access}</td>
                <td className="text-muted-foreground hidden px-2 py-3 @min-[42rem]/access:table-cell">
                  {row.date}
                </td>
                <td className="text-muted-foreground hidden px-2 py-3 @min-[42rem]/access:table-cell">
                  <span className="block truncate">{row.meta}</span>
                  {row.metaDetail ? (
                    <span className="block break-words">{row.metaDetail}</span>
                  ) : null}
                </td>
                <td className="pr-2 text-right md:pr-4">{row.menu ?? null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {closed.length > 0 && showClosedLabel ? (
        <div
          className={cn("px-4 py-2 md:px-6", visible.length > 0 && "border-t")}
        >
          <InlineAction
            tone="muted"
            size="sm"
            aria-expanded={showClosed}
            onClick={() => setShowClosed((was) => !was)}
            data-testid={toggleTestId}
          >
            {showClosed ? hideClosedLabel : showClosedLabel(closed.length)}
          </InlineAction>
        </div>
      ) : null}
    </div>
  );
}
