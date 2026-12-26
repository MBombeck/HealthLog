"use client";

import { MoreHubGroups } from "@/components/layout/more-hub-groups";
import type { MobileMoreHubEntry } from "@/components/layout/nav-model";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { useTranslations } from "@/lib/i18n/context";

export interface MoreSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: ReadonlyArray<MobileMoreHubEntry>;
  isActive: (href: string) => boolean;
}

/** The "More" sheet: the rest of the app, grouped. Its description is for
 * screen readers only; the title says what the sheet is. */
export function MoreSheet({
  open,
  onOpenChange,
  entries,
  isActive,
}: MoreSheetProps) {
  const { t } = useTranslations();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        // The sheet auto-sizes to its content; padding-bottom respects
        // the iOS safe area so the inner buttons stay reachable above
        // the home-indicator on iPhone-X-class devices.
        // `gap-0`: the grip sits flush above the header, and the grid
        // takes the header's old 16 px gap as its own top padding.
        className="shell-desktop:hidden mx-auto max-w-md gap-0 rounded-t-xl pb-[calc(var(--safe-area-bottom)+1rem)]"
        data-testid="bottom-nav-more-sheet"
      >
        {/* `pb-0`: the groups' own 16 px top padding is the one space
            between the title and the first group. */}
        <SheetHeader className="pb-0">
          <SheetTitle>{t("nav.moreSheetTitle")}</SheetTitle>
          <SheetDescription className="sr-only">
            {t("nav.moreSheetDescription")}
          </SheetDescription>
        </SheetHeader>
        <MoreHubGroups
          entries={entries}
          isActive={isActive}
          onNavigate={() => onOpenChange(false)}
        />
      </SheetContent>
    </Sheet>
  );
}
