"use client";

import { useId, useState, type ReactNode } from "react";
import { History, Loader2 } from "lucide-react";

import {
  GrantHistoryRow,
  isOpenGrant,
} from "@/components/settings/access/grant-row";
import { SettingsCard } from "@/components/settings/settings-card";
import { useOpenOnAnchor } from "@/components/settings/use-open-on-anchor";
import { ListCapNotice } from "@/components/ui/list-cap-notice";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { SettingLinkRow } from "@/components/ui/setting-link-row";
import { SettingRows } from "@/components/ui/setting-row";
import { useInstant } from "@/hooks/use-instant";
import { useTranslations } from "@/lib/i18n/context";
import {
  useAccountGrants,
  useRecordActivity,
  type GrantRow,
  type RecordActivityEntry,
} from "@/lib/queries/use-account-grants";
import { recordActivityVerbLine } from "@/lib/record-activity/activity-verb";
import { accountLabel } from "@/lib/sharing/account-access-view";

/**
 * What is over: grants that ended or lapsed, from both sides, and when this
 * record was opened and by whom. One row on the page, one sheet behind it.
 * "Who had access, from when to when, and who ended it" is a question asked
 * now and then; who has access today is the one the page answers at a glance.
 *
 * Nothing has ended and nobody has opened the record: no row
 * (`src/lib/data/shown.ts`).
 */
export function AccessHistory() {
  const { t } = useTranslations();
  const [open, setOpen] = useState(false);
  const grants = useAccountGrants();
  const activity = useRecordActivity();
  useOpenOnAnchor("record-activity", () => setOpen(true));

  const given = (grants.data?.given ?? []).filter((g) => !isOpenGrant(g));
  const received = (grants.data?.received ?? []).filter((g) => !isOpenGrant(g));
  const entries = activity.data?.entries ?? [];
  if (
    given.length + received.length + entries.length === 0 &&
    !activity.isError
  ) {
    return null;
  }

  return (
    <SettingsCard flush data-slot="access-history-card">
      <SettingRows>
        <SettingLinkRow
          id="record-activity"
          className="scroll-mt-28"
          data-slot="access-history-open"
          icon={History}
          label={t("recordSharing.history.title")}
          onSelect={() => setOpen(true)}
        />
      </SettingRows>
      <ResponsiveSheet
        open={open}
        onOpenChange={setOpen}
        title={t("recordSharing.history.title")}
      >
        <div className="space-y-6">
          <EndedGrants
            title={t("recordSharing.history.given")}
            grants={given}
            side="given"
          />
          <EndedGrants
            title={t("recordSharing.history.received")}
            grants={received}
            side="received"
          />
          <RecordActivityList />
        </div>
      </ResponsiveSheet>
    </SettingsCard>
  );
}

function HistoryGroup({
  title,
  slot,
  children,
}: {
  title: string;
  slot: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section data-slot={slot} aria-labelledby={id}>
      <h3 id={id} className="text-sm font-medium">
        {title}
      </h3>
      {children}
    </section>
  );
}

export function EndedGrants({
  title,
  grants,
  side,
}: {
  title: string;
  grants: GrantRow[];
  side: "given" | "received";
}) {
  if (grants.length === 0) return null;
  return (
    <HistoryGroup title={title} slot={`grants-ended-${side}`}>
      <ul className="divide-border/70 divide-y">
        {grants.map((grant) => (
          <GrantHistoryRow key={grant.id} grant={grant} side={side} />
        ))}
      </ul>
    </HistoryGroup>
  );
}

/**
 * When this record was opened, and by whom: one row per person and day with a
 * count, not one per request. What the owner did never appears here.
 *
 * Rows are purged on the operator's retention schedule, which Privacy >
 * Retention states; the cap notice says when the list stopped at its ceiling.
 */
export function RecordActivityList() {
  const { t } = useTranslations();
  const { data, isLoading, isError, error, refetch } = useRecordActivity();
  const entries = data?.entries ?? [];
  if (!isLoading && !isError && entries.length === 0) return null;
  return (
    <HistoryGroup
      title={t("recordSharing.activity.title")}
      slot="record-activity"
    >
      {isLoading && (
        <Loader2
          className="text-muted-foreground mt-2 size-5 animate-spin motion-reduce:animate-none"
          aria-label={t("common.loading")}
        />
      )}
      {isError && (
        <QueryErrorRow inset error={error} onRetry={() => void refetch()} />
      )}
      {entries.length > 0 && (
        <ul
          data-slot="record-activity-list"
          className="divide-border/70 divide-y"
        >
          {entries.map((entry) => (
            <ActivityRow key={entry.id} entry={entry} />
          ))}
        </ul>
      )}
      <ListCapNotice cap={data?.cap} />
    </HistoryGroup>
  );
}

function ActivityRow({ entry }: { entry: RecordActivityEntry }) {
  const { t } = useTranslations();
  const instant = useInstant();

  // A deleted account renders as one: the audit column is not a foreign key,
  // so the id outlives the person, and showing nothing would read as though
  // the owner had done it themselves.
  const who = entry.actor
    ? accountLabel(entry.actor)
    : t("recordSharing.activity.deletedAccount");

  return (
    <li
      data-slot="record-activity-row"
      className="flex items-baseline justify-between gap-3 py-2"
    >
      <span className="min-w-0 text-sm">
        {entry.accesses === null
          ? recordActivityVerbLine(t, entry.action, who)
          : t("recordSharing.activity.opened", {
              name: who,
              count: entry.accesses,
            })}
      </span>
      <span className="text-muted-foreground shrink-0 text-xs">
        {instant(entry.createdAt)}
      </span>
    </li>
  );
}
