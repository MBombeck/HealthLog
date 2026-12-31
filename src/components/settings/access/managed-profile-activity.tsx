"use client";

import { Loader2 } from "lucide-react";

import { ListCapNotice } from "@/components/ui/list-cap-notice";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { useAuth } from "@/hooks/use-auth";
import { useInstant } from "@/hooks/use-instant";
import { useTranslations } from "@/lib/i18n/context";
import { useManagedProfileActivity } from "@/lib/queries/use-managed-profiles";
import type { RecordActivityEntry } from "@/lib/queries/use-account-grants";
import { recordActivityVerbLine } from "@/lib/record-activity/activity-verb";
import { accountLabel } from "@/lib/sharing/account-access-view";

/**
 * #1403: who did what in a managed profile, from the guardian's own account.
 *
 * Nobody signs in to a managed profile, so every line here is a guardian's,
 * the reader's own included ("you"). It stands in the sheet the profile's
 * menu opens, so the read runs only when somebody asks for it.
 */
export function ManagedProfileActivity({ profileId }: { profileId: string }) {
  const { t } = useTranslations();
  const { data, isLoading, isError, error, refetch } =
    useManagedProfileActivity(profileId);
  const entries = data?.entries ?? [];
  return (
    <div data-slot="managed-profile-activity" className="space-y-3">
      <ListCapNotice cap={data?.cap} />
      {isLoading && (
        <Loader2
          className="text-muted-foreground size-5 animate-spin motion-reduce:animate-none"
          aria-label={t("common.loading")}
        />
      )}
      {isError && (
        <QueryErrorRow inset error={error} onRetry={() => void refetch()} />
      )}
      {data && entries.length === 0 && (
        <p className="text-sm">{t("recordSharing.managedActivity.empty")}</p>
      )}
      {entries.length > 0 && (
        <ul data-slot="managed-profile-activity-list" className="divide-y">
          {entries.map((entry) => (
            <ActivityRow key={entry.id} entry={entry} />
          ))}
        </ul>
      )}
    </div>
  );
}

function ActivityRow({ entry }: { entry: RecordActivityEntry }) {
  const { t } = useTranslations();
  const instant = useInstant();
  const { user } = useAuth();
  const who = !entry.actor
    ? t("recordSharing.activity.deletedAccount")
    : entry.actor.id === user?.id
      ? t("recordSharing.managedActivity.you")
      : accountLabel(entry.actor);
  return (
    <li
      data-slot="managed-profile-activity-row"
      className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2"
    >
      <span className="text-foreground text-sm">
        {entry.accesses === null
          ? managedActivityLine(t, entry.action, who)
          : t("recordSharing.managedActivity.opened", {
              name: who,
              count: entry.accesses,
            })}
      </span>
      <span className="text-muted-foreground text-xs">
        {instant(entry.createdAt)}
      </span>
    </li>
  );
}

type Translator = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/** The feed's sentence for a managed profile: its own fallback and settings line. */
export function managedActivityLine(
  t: Translator,
  action: string,
  who: string,
): string {
  if (action.startsWith("record-settings.") && action.endsWith(".update")) {
    return t("recordSharing.managedActivity.settingsUpdate", { name: who });
  }
  const line = recordActivityVerbLine(t, action, who);
  // The owner's feed says "made a change in your record" for an action it
  // has no verb for; this is not the reader's record.
  return line === t("recordSharing.activity.acted", { name: who })
    ? t("recordSharing.managedActivity.acted", { name: who })
    : line;
}
