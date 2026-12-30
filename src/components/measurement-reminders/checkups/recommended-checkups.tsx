"use client";

import { EyeOff, Plus } from "lucide-react";

import { ActionMenu } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { InlineAction } from "@/components/ui/inline-action";
import { ListGroup, ListHeading, ListItem } from "@/components/ui/list-row";
import {
  useCheckupRecommendations,
  useRecommendationChoices,
} from "@/hooks/use-checkup-recommendations";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import {
  recommendationMeta,
  recommendationName,
} from "@/lib/checkups/recommendation-text";
import type { CheckupRecommendation } from "@/lib/checkups/recommendations";
import { useTranslations } from "@/lib/i18n/context";

/** Where the birth date and the sex are entered. */
const PROFILE_FIELDS = "/settings/account#profile";

/**
 * "Recommended for you" under the person's own reminders: the officially
 * recommended check-ups that apply, each with its rhythm, its ages and its
 * source. It repeats the rule and says nothing about the person. The server
 * decides which ones apply; without any the block is not there.
 */
export function RecommendedCheckups({
  enabled,
  onAdd,
}: {
  enabled: boolean;
  /** Open the create sheet with the recommendation filled in. */
  onAdd: (name: string, item: CheckupRecommendation) => void;
}) {
  const { t } = useTranslations();
  const { canManageDomain, inSharedRecord } = useRecordCapabilities();
  const canAdd = canManageDomain("measurements");
  const { data } = useCheckupRecommendations(enabled);
  const { setHidden } = useRecommendationChoices();
  if (!data) return null;

  // The profile fields are the owner's: a delegate has no way to them.
  const missing = inSharedRecord ? [] : data.missing;
  if (missing.length === 0 && data.items.length === 0) return null;

  return (
    <section className="space-y-3" data-slot="recommended-checkups">
      <ListHeading title={t("checkups.recommendations.title")} />
      <ListGroup>
        {missing.length > 0 ? (
          <ListItem
            data-slot="recommended-checkups-missing"
            href={PROFILE_FIELDS}
            title={t(
              `checkups.recommendations.missing.${missing.length > 1 ? "both" : missing[0]}`,
            )}
          />
        ) : null}
        {data.items.map((item) => {
          const name = recommendationName(item, t);
          return (
            <ListItem
              key={item.id}
              data-recommendation={item.id}
              title={name}
              meta={
                <span className="flex min-w-0 gap-2">
                  <span className="truncate">
                    {recommendationMeta(item, t)}
                  </span>
                  <InlineAction tone="muted" asChild className="shrink-0">
                    <a
                      href={item.source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {item.source.label}
                    </a>
                  </InlineAction>
                </span>
              }
              trailing={
                canAdd ? (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="text-muted-foreground hover:text-foreground max-sm:size-11 sm:size-9"
                      data-slot="recommendation-add"
                      aria-label={t("checkups.recommendations.add", { name })}
                      onClick={() => onAdd(name, item)}
                    >
                      <Plus className="size-4" aria-hidden />
                    </Button>
                    {inSharedRecord ? null : (
                      <ActionMenu quiet slot="recommendation-menu">
                        <DropdownMenuItem
                          onSelect={() => void setHidden(item.id, true)}
                        >
                          <EyeOff className="mr-2 size-4" aria-hidden />
                          {t("checkups.recommendations.hide")}
                        </DropdownMenuItem>
                      </ActionMenu>
                    )}
                  </>
                ) : undefined
              }
            />
          );
        })}
      </ListGroup>
    </section>
  );
}
