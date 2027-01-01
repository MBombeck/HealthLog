"use client";

/**
 * Opens the comparison for the entries of the selected period. One entry
 * opens at once; several are offered by name.
 */
import { ArrowLeftRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTranslations } from "@/lib/i18n/context";

import { compareName, type CompareTarget } from "./compare-model";
import { useItemWords } from "./item-words";

export function CompareButton({
  targets,
  pending,
  focused,
  onCompare,
}: {
  targets: readonly CompareTarget[];
  /** A comparison is on its way. */
  pending: boolean;
  /** The comparison was just closed: the focus comes back here. */
  focused: boolean;
  onCompare: (target: CompareTarget) => void;
}) {
  const { t } = useTranslations();
  const words = useItemWords();
  if (targets.length === 0) return null;
  const only = targets.length === 1 ? targets[0] : null;
  const button = (
    <Button
      variant="outline"
      aria-busy={pending}
      disabled={pending}
      autoFocus={focused}
      onClick={only ? () => onCompare(only) : undefined}
      data-slot="timeline-compare-open"
    >
      <ArrowLeftRight className="size-4" aria-hidden="true" />
      {t("timeline.compare.open")}
    </Button>
  );
  if (only) return button;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {targets.map((target) => (
          <DropdownMenuItem
            key={`${target.lane}-${target.item.id}`}
            onSelect={() => onCompare(target)}
          >
            {compareName(words(target.item))}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
