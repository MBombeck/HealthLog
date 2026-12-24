"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { MessagesSquare, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { AccessRowMenu } from "@/components/settings/access-table";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { SettingsCardActions } from "@/components/settings/_card-actions";
import { ConversationTranscript } from "@/components/insights/coach-panel/conversation-transcript";
import {
  useCoachConversationHistory,
  useDeleteCoachConversationWithUndo,
} from "@/components/insights/coach-panel/use-coach";
import { useInstant } from "@/hooks/use-instant";
import { useTranslations } from "@/lib/i18n/context";

/**
 * The Coach's stored conversations, readable and deletable from Settings.
 *
 * A conversation is the person's own record, not a cache, so it stays
 * reachable whatever the Coach's state: switched off by the operator, hidden
 * by the person, without a provider or without consent. Each row opens its
 * transcript in place and can be deleted (with the same undo window the
 * conversation list uses). Reading and deleting never ask the Coach; the
 * routes behind them are data routes.
 *
 * The card links to `/coach/conversations`, which stays reachable and
 * read-only with the Coach off, so the full list and its search are one step
 * away even when no navigation entry leads there.
 *
 * `hideWhenEmpty`: no skeleton while the list loads.
 * Settings → AI mounts it that way while the Coach is off, so it appears only
 * when there is something to see.
 */
export function CoachConversationsMemoryCard({
  isAuthenticated,
  hideWhenEmpty = false,
}: {
  isAuthenticated: boolean;
  hideWhenEmpty?: boolean;
}) {
  const { t } = useTranslations();
  const instant = useInstant();
  const [openId, setOpenId] = useState<string | null>(null);
  const history = useCoachConversationHistory({ enabled: isAuthenticated });
  const { pendingDeleteIds, requestDelete, undoDelete } =
    useDeleteCoachConversationWithUndo();

  const visible = useMemo(
    () => history.conversations.filter((c) => !pendingDeleteIds.has(c.id)),
    [history.conversations, pendingDeleteIds],
  );

  // A failed read is not an empty one: it shows its error (UI standards §6).
  if (hideWhenEmpty && history.isLoading) return null;

  function remove(id: string) {
    requestDelete(id);
    if (openId === id) setOpenId(null);
    toast.success(t("insights.coach.historyDeleted"), {
      action: { label: t("common.undo"), onClick: () => undoDelete(id) },
    });
  }

  // No conversation: no card (`src/lib/data/shown.ts`).
  if (!history.isLoading && !history.isError && visible.length === 0) {
    return null;
  }

  return (
    <SettingsCard
      as="section"
      aria-labelledby="settings-coach-conversations-title"
      data-testid="settings-coach-conversations-card"
    >
      <SettingsCardHeader
        anchor="coach-conversations"
        icon={MessagesSquare}
        titleId="settings-coach-conversations-title"
        title={t("settings.ai.coachConversations.title")}
      />
      {history.isError ? (
        <QueryErrorRow
          inset
          error={history.error}
          onRetry={() => void history.refetch()}
        />
      ) : history.isLoading ? (
        <Skeleton className="h-24 w-full rounded-lg" />
      ) : (
        <ul className="divide-border/70 divide-y">
          {visible.map((c) => (
            <li key={c.id} data-testid="settings-coach-conversation">
              <div className="flex items-center gap-2 py-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setOpenId((current) => (current === c.id ? null : c.id))
                  }
                  aria-expanded={openId === c.id}
                  data-slot="settings-coach-conversation-open"
                  className="flex min-h-11 min-w-0 flex-1 flex-col justify-center text-left"
                >
                  <span className="truncate text-sm font-medium">
                    {c.title}
                  </span>
                  <span className="text-muted-foreground text-xs">
                    {instant(c.updatedAt)}
                  </span>
                </button>
                <AccessRowMenu
                  label={t("settings.tokenList.menuLabel", { name: c.title })}
                  slot="settings-coach-conversation"
                >
                  {/* No question first: the list, the rail and this card share
                      one delete with an undo. */}
                  <DropdownMenuItem
                    variant="destructive"
                    onSelect={() => remove(c.id)}
                    data-slot="settings-coach-conversation-delete"
                  >
                    <Trash2 aria-hidden="true" />
                    {t("insights.coach.historyDeleteAria")}
                  </DropdownMenuItem>
                </AccessRowMenu>
              </div>
              {openId === c.id ? <ConversationTranscript id={c.id} /> : null}
            </li>
          ))}
        </ul>
      )}
      <SettingsCardActions>
        {history.hasNextPage ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={history.isFetchingNextPage}
            onClick={() => void history.fetchNextPage()}
          >
            {t("settings.ai.coachConversations.more")}
          </Button>
        ) : null}
        {visible.length > 0 ? (
          <Button asChild variant="outline" size="sm">
            <Link
              href="/coach/conversations"
              data-slot="settings-coach-conversations-open-all"
            >
              {t("settings.ai.coachConversations.openAll")}
            </Link>
          </Button>
        ) : null}
      </SettingsCardActions>
    </SettingsCard>
  );
}
