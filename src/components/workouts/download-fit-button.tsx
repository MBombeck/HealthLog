"use client";

import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  holdsOwnerRights,
  useRecordCapabilities,
} from "@/hooks/use-record-capabilities";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

/**
 * Whether a workout has an original FIT file to hand out: only a Garmin
 * workout does, fetched from Garmin on demand by
 * `GET /api/export/workouts/{id}/fit`.
 */
export function hasGarminOriginal(workout: {
  source: string;
  externalId: string | null;
}): boolean {
  return workout.source === "GARMIN" && /^\d+$/.test(workout.externalId ?? "");
}

/**
 * The detail page's FIT download: a ghost icon in the page header cluster,
 * beside edit and delete. A plain link, so the browser saves the file the
 * route answers. Renders nothing for a workout without a Garmin original, and
 * nothing without the owner's rights: the route is the owner's alone.
 */
export function DownloadFitButton({
  workout,
}: {
  workout: { id: string; source: string; externalId: string | null };
}) {
  const { t } = useTranslations();
  const caps = useRecordCapabilities();
  if (!holdsOwnerRights(caps) || !hasGarminOriginal(workout)) return null;
  const label = t("insights.workouts.downloadFit");
  return (
    <Button
      asChild
      variant="ghost"
      size="icon"
      data-slot="workout-download-fit"
      className={cn(
        "text-muted-foreground hover:text-foreground relative",
        "before:absolute before:-inset-1.5 before:content-['']",
      )}
    >
      <a
        href={`/api/export/workouts/${encodeURIComponent(workout.id)}/fit`}
        download
        aria-label={label}
        title={label}
      >
        <Download className="size-4" aria-hidden="true" />
      </a>
    </Button>
  );
}
