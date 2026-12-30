"use client";

/**
 * The account's own address book of doctors and practices.
 *
 * **Record content, not configuration**, so it does not live in Settings: a
 * settings surface configures behaviour, and a list of one's own doctors
 * configures nothing. It sits beside the visits that name it.
 *
 * Deleting is a soft delete and the visits that referenced the entry keep it.
 * The confirmation says so in one sentence, because a person deleting a doctor
 * has every reason to fear their history goes with it.
 */
import { ContactRound, Plus } from "lucide-react";
import dynamic from "next/dynamic";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterBarSearch } from "@/components/ui/filter-bar-search";
import { ListGroup, ListHeading, ListItem } from "@/components/ui/list-row";
import { PageHeader } from "@/components/ui/page-header";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { Skeleton } from "@/components/ui/skeleton";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import {
  usePractitionerMutations,
  usePractitioners,
  type Practitioner,
} from "@/hooks/use-practitioners";
import { CARE_VISITS_PATH as VISITS } from "@/lib/encounters/visit-links";
import { useTranslations } from "@/lib/i18n/context";
import { undoAction } from "@/lib/undo-toast";

/** Its fields and pickers load with the first open, not with the page. */
const PractitionerSheet = dynamic(
  () => import("./practitioner-sheet").then((m) => m.PractitionerSheet),
  { ssr: false },
);

/**
 * Delete an entry, with an Undo: the delete is soft, and the restore brings
 * the entry back. Each delete answers on its own promise: the callbacks
 * `mutate` takes fire for the latest call only, so of two quick deletes only
 * the second offered an Undo.
 */
export function deleteWithUndo(
  { remove, restore }: ReturnType<typeof usePractitionerMutations>,
  id: string,
  t: (key: string) => string,
) {
  remove.mutateAsync(id).then(
    () =>
      toast.success(t("practitioners.deleted"), {
        ...undoAction(
          t,
          () =>
            void restore.mutateAsync(id).catch((failure) =>
              showErrorToast(t("practitioners.restoreFailed"), {
                cause: failure,
              }),
            ),
        ),
      }),
    (failure) =>
      showErrorToast(t("practitioners.deleteFailed"), { cause: failure }),
  );
}

export function PractitionerList({ enabled = true }: { enabled?: boolean }) {
  const { t } = useTranslations();
  const { canWriteDomain, canManageDomain } = useRecordCapabilities();
  // `POST /api/practitioners` answers at WRITE; editing and deleting at MANAGE.
  const canAddPractitioner = canWriteDomain("profile");
  const canManageProfile = canManageDomain("profile");
  const [term, setTerm] = useState("");
  const debounced = useDebouncedValue(term, 250);
  const list = usePractitioners(debounced, enabled);
  const mutations = usePractitionerMutations();

  const [editing, setEditing] = useState<Practitioner | "new" | null>(null);
  const [deleting, setDeleting] = useState<Practitioner | null>(null);
  // Bumped on every open so the sheet remounts with a fresh draft rather than
  // copying props into state from an effect.
  const [session, setSession] = useState(0);
  const openSheet = (target: Practitioner | "new") => {
    setEditing(target);
    setSession((n) => n + 1);
  };

  const rows = useMemo(() => list.data ?? [], [list.data]);

  // Group the flat list by specialty so a long address book reads by field
  // ("Zahnmedizin", "Hausarzt", …) instead of one undifferentiated column.
  // Specialty is exact free-text: each distinct string is its own group,
  // named groups sorted alphabetically, the unspecified rows collected into
  // one group that always sits last. When nothing carries a specialty the
  // headers are suppressed — a lone "no specialty" heading over every row is
  // noise, so the list degrades to the flat form it had before.
  const groups = useMemo(() => {
    const bySpecialty = new Map<string | null, Practitioner[]>();
    for (const row of rows) {
      const key = row.specialty?.trim() ? row.specialty.trim() : null;
      const bucket = bySpecialty.get(key);
      if (bucket) bucket.push(row);
      else bySpecialty.set(key, [row]);
    }
    const named = [...bySpecialty.entries()]
      .filter((entry): entry is [string, Practitioner[]] => entry[0] !== null)
      .sort((a, b) => a[0].localeCompare(b[0]));
    const unspecified = bySpecialty.get(null);
    return unspecified
      ? [...named, [null, unspecified] as [null, Practitioner[]]]
      : named;
  }, [rows]);
  const showGroupHeadings = groups.some(([specialty]) => specialty !== null);

  const addButton = canAddPractitioner ? (
    <Button
      type="button"
      data-slot="practitioner-add"
      onClick={() => openSheet("new")}
    >
      <Plus className="size-4" aria-hidden />
      {t("common.add")}
    </Button>
  ) : null;

  return (
    <section className="space-y-4">
      <PageHeader
        title={t("practitioners.title")}
        backLink={{ href: VISITS, label: t("encounters.sectionTitle") }}
        // The empty state carries the add action, so the header has none then.
        actions={
          list.isSuccess && !debounced && rows.length === 0 ? null : addButton
        }
      />

      <FilterBarSearch
        value={term}
        onChange={setTerm}
        placeholder={t("practitioners.searchPlaceholder")}
        label={t("practitioners.searchPlaceholder")}
        slot="practitioner-search"
      />

      {list.isError ? (
        <QueryErrorCard
          error={list.error}
          title={t("practitioners.loadError")}
          onRetry={() => void list.refetch()}
        />
      ) : list.isPending ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-16 w-full rounded-xl" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<ContactRound className="size-6" aria-hidden />}
          title={t(
            debounced
              ? "practitioners.noMatchTitle"
              : "practitioners.emptyTitle",
          )}
          action={debounced ? undefined : (addButton ?? undefined)}
        />
      ) : (
        <div className="space-y-4" data-slot="practitioner-list">
          {groups.map(([specialty, groupRows]) => (
            <div key={specialty ?? "__unspecified__"} className="space-y-3">
              {showGroupHeadings ? (
                <ListHeading
                  title={specialty ?? t("practitioners.noSpecialtyGroup")}
                  data-slot="practitioner-group-heading"
                  data-specialty={specialty ?? ""}
                />
              ) : null}
              <ListGroup>
                {groupRows.map((row) => (
                  <ListItem
                    key={row.id}
                    data-slot="practitioner-row"
                    title={row.name}
                    // Under its group's heading the specialty is not said twice.
                    meta={
                      [
                        row.practice,
                        showGroupHeadings ? null : row.specialty,
                        row.location,
                      ]
                        .filter(Boolean)
                        .join(", ") || undefined
                    }
                    onSelect={
                      canManageProfile ? () => openSheet(row) : undefined
                    }
                  />
                ))}
              </ListGroup>
            </div>
          ))}
        </div>
      )}

      {session > 0 ? (
        <PractitionerSheet
          key={session}
          open={editing !== null}
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
          practitioner={editing === "new" ? null : editing}
          onDelete={(row) => {
            setEditing(null);
            setDeleting(row);
          }}
        />
      ) : null}

      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("practitioners.deleteTitle")}
            </AlertDialogTitle>
            {/* The one sentence that matters: the old visits stay. */}
            <AlertDialogDescription>
              {t("practitioners.deleteDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (!deleting) return;
                const id = deleting.id;
                setDeleting(null);
                deleteWithUndo(mutations, id, t);
              }}
            >
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
