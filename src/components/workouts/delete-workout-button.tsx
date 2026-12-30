"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import {
  useRecordCapabilities,
  holdsOwnerRights,
} from "@/hooks/use-record-capabilities";
import { apiDelete } from "@/lib/api/api-fetch";
import { useTranslations } from "@/lib/i18n/context";
import {
  invalidateKeys,
  queryKeys,
  refetchInactiveDailyReads,
  workoutDependentKeys,
} from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "@/components/ui/confirm-button";

/**
 * Whether a workout can be deleted from its detail page: any workout in one's
 * own record, whatever its source. `DELETE /api/workouts/{id}` remembers a
 * synced one, so the next sync does not bring it back. The route takes the
 * owner rule, so the owner or a managed profile's guardian is offered it
 * (#1615) and an adult's delegate never is.
 */
export function canDeleteWorkout(
  caps: Parameters<typeof holdsOwnerRights>[0],
): boolean {
  return holdsOwnerRights(caps);
}

/**
 * Delete, then drop the deleted detail from the cache and refresh the rest of
 * the workout reads (list, dashboard tile, the day and the timeline) and the
 * two daily reads the route evicted server-side. The detail is removed rather than invalidated, so
 * nothing refetches a row that no longer exists.
 */
export async function deleteWorkout(
  id: string,
  queryClient: QueryClient,
): Promise<void> {
  await apiDelete(`/api/workouts/${encodeURIComponent(id)}`);
  queryClient.removeQueries({ queryKey: queryKeys.workoutDetail(id) });
  void invalidateKeys(queryClient, workoutDependentKeys);
  void refetchInactiveDailyReads(queryClient);
}

/**
 * The detail page's delete control: a ghost icon in the page header cluster
 * that asks before it deletes. Renders nothing for a workout it may not
 * delete.
 */
export function DeleteWorkoutButton({ workout }: { workout: { id: string } }) {
  const { t } = useTranslations();
  const router = useRouter();
  const queryClient = useQueryClient();
  const capabilities = useRecordCapabilities();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (!canDeleteWorkout(capabilities)) return null;

  async function handleDelete() {
    if (deleting) return;
    setDeleting(true);
    try {
      await deleteWorkout(workout.id, queryClient);
      toastWrittenOutcome("success", t("insights.workouts.manual.deleted"));
      setOpen(false);
      router.replace("/insights/workouts");
    } catch {
      toastWrittenOutcome("failed", t("insights.workouts.manual.deleteError"));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        data-slot="workout-delete"
        aria-label={t("insights.workouts.manual.deleteLabel")}
        title={t("insights.workouts.manual.deleteLabel")}
        onClick={() => setOpen(true)}
        className={cn(
          "text-muted-foreground hover:text-foreground relative",
          "before:absolute before:-inset-1.5 before:content-['']",
        )}
      >
        <Trash2 className="size-4" aria-hidden="true" />
      </Button>
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={t("insights.workouts.manual.deleteConfirmTitle")}
        body={t("insights.workouts.manual.deleteConfirmDescription")}
        confirmLabel={t("common.delete")}
        onConfirm={() => void handleDelete()}
        pending={deleting}
        holdOpen
        destructive
        testId="workout-delete"
      />
    </>
  );
}
