"use client";

import { SquarePen } from "lucide-react";

import { TopBarActions } from "@/components/layout/top-bar-actions";
import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

import { PANEL_HEADER_BUTTON } from "./conversations-panel";

/**
 * New conversation, at the top of the conversation it leaves: in the top bar
 * on the page, in the strip under the header in the drawer.
 *
 * It wears a pen on a sheet, not a plus. The plus is the bottom bar's (record
 * something) and the composer's (attach something), and a floating plus above
 * them read as a second one of the same.
 */
export function NewChatButton({
  onNewChat,
  className,
}: {
  onNewChat: () => void;
  className?: string;
}) {
  const { t } = useTranslations();
  const label = t("insights.coach.newConversation");
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-slot="coach-new-chat"
      onClick={onNewChat}
      aria-label={label}
      title={label}
      className={cn("text-muted-foreground hover:text-foreground", className)}
    >
      <SquarePen className="size-5 pointer-fine:size-4" aria-hidden="true" />
    </Button>
  );
}

/** The page's: in the top bar, before the conversations toggle. */
export function PageNewChatButton({ onNewChat }: { onNewChat: () => void }) {
  return (
    <TopBarActions>
      <NewChatButton
        onNewChat={onNewChat}
        className={cn(PANEL_HEADER_BUTTON, "order-first")}
      />
    </TopBarActions>
  );
}
