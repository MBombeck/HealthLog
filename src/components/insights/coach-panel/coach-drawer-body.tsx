"use client";

import { ChevronLeft, MessagesSquare } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n/context";

/**
 * v1.4.20 — pure presentational body for `<CoachDrawer>`.
 *
 * The drawer's outer Radix `<Sheet>` does not surface in SSR (its
 * portal is client-only), so the unit suite couldn't pin the
 * mobile-only rail-tray triggers via the `<CoachDrawer>` itself.
 * Lifting the body grid + chevron triggers + composer slot up here
 * gives the test a node-renderable surface; the `<CoachDrawer>`
 * itself stays the integrating shell that owns state + the trays.
 *
 * The component is stateless: the parent owns the tray state and
 * passes the open-toggles + slot content.
 *
 * The sources rail is hidden by default on every viewport and slides in as the
 * right-edge tray. The "Conversations" button hands off to the full-page Coach
 * route, which has a layout of its own.
 */
export interface CoachDrawerBodyProps {
  thread: React.ReactNode;
  composer: React.ReactNode;
  /** The New conversation button, floating above the composer. */
  newChat?: React.ReactNode;
  onHistoryClick: () => void;
  onOpenSourcesTray: () => void;
}

export function CoachDrawerBody({
  thread,
  composer,
  newChat,
  onHistoryClick,
  onOpenSourcesTray,
}: CoachDrawerBodyProps) {
  const { t } = useTranslations();
  return (
    <div
      data-slot="coach-drawer-body"
      className="grid min-h-0 flex-1 grid-cols-1"
    >
      {/* Centre — message thread. */}
      <main
        data-slot="coach-drawer-thread"
        className="flex h-full min-h-0 min-w-0 flex-col"
      >
        {/* v1.4.27 — rail-tray triggers lifted out of the
            absolute overlay into a sub-header strip so the buttons
            sit at a 44 px tap target and never overlay the first
            message bubble. */}
        <div
          data-slot="coach-drawer-rail-tray-strip"
          className="border-border/70 flex h-14 shrink-0 items-center justify-between gap-2 border-b px-3 sm:px-4"
        >
          <Button
            type="button"
            variant="ghost"
            onClick={onHistoryClick}
            data-slot="coach-drawer-history-tray-trigger"
            aria-label={t("insights.coach.historyTitle")}
            className="text-muted-foreground hover:text-foreground min-h-11 gap-1.5 text-xs"
          >
            <MessagesSquare className="size-4" aria-hidden="true" />
            {t("insights.coach.historyTitle")}
          </Button>
          {/* Sources toggle — the rail is hidden by default on every
              viewport and opens as the right-edge tray. */}
          <Button
            type="button"
            variant="ghost"
            onClick={onOpenSourcesTray}
            data-slot="coach-drawer-sources-tray-trigger"
            aria-label={t("insights.coach.sourcesTitle")}
            className="text-muted-foreground hover:text-foreground ml-auto min-h-11 gap-1.5 text-xs"
          >
            {t("insights.coach.sourcesTitle")}
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Button>
        </div>

        {/* v1.18.6.1 — the thread wrapper must be a flex column itself so the
            `<MessageThread>` scroll region resolves a bounded height. */}
        <div className="flex min-h-0 flex-1 flex-col">{thread}</div>
        {/* Composer pinned to the bottom. */}
        <div
          data-slot="coach-drawer-composer"
          className="border-border/70 @container/composer relative flex flex-col gap-2 border-t p-3 pb-[calc(var(--safe-area-bottom)+0.75rem)] sm:p-4 sm:pb-[calc(var(--safe-area-bottom)+1rem)]"
        >
          {composer}
          {newChat}
        </div>
      </main>
    </div>
  );
}
