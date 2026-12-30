"use client";

/**
 * The records related to the one on screen, as the shared link row
 * (`RecordLinksRow`), and the button that opens the pickers.
 *
 * Every chip comes from the detail read's `related[]`, resolved on the
 * server: the label, the date, the web path and how the relation runs (a
 * stored link, a visit both are filed against, or a medication's efficacy
 * target). The client renders it and never re-derives it, so the web, iOS
 * and a push link all open the same place.
 *
 * With `edit`, the row carries the one "Link" button: it picks a family and
 * opens that family's picker, which writes through the record's own links
 * route (`POST/DELETE /api/<record>/{id}/links`) one change at a time and
 * refreshes the detail read afterwards. Those routes are own-account only,
 * so the button renders only in the caller's own record. A module that is
 * off leaves no entry behind, the same rule the visit form follows.
 */
import dynamic from "next/dynamic";
import { useMemo, useState } from "react";

import type { LinkableKind } from "@/components/links/related-pickers";
import { openOnDemand } from "@/components/ui/open-on-demand";

import { type EntityLinkOption } from "@/components/links/entity-link-picker";
import {
  RecordLinkAddButton,
  RecordLinksRow,
  relatedChips,
  relatedRowLabel,
  type RecordLinkChipData,
} from "@/components/links/record-links";
import { useCalendarDate } from "@/hooks/use-calendar-date";
import { useAuth } from "@/hooks/use-auth";
import {
  useRecordCapabilities,
  holdsOwnerRights,
} from "@/hooks/use-record-capabilities";
import { apiDelete, apiPost } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import type { RelatedLink } from "@/lib/links/related";
import {} from "@/lib/encounters/visit-links";

type RelatedKind = RelatedLink["kind"];

/** The pickers' code loads with the first one that opens. */
const RelatedPicker = openOnDemand(
  dynamic(() => import("./related-pickers").then((m) => m.RelatedPicker), {
    ssr: false,
  }),
);

/** The module each pickable kind belongs to; the visit is core. */
const KIND_MODULE: Record<LinkableKind, string | null> = {
  conditionEpisode: "illness",
  document: "inboundDocuments",
  encounter: null,
  medication: "medications",
  vaccination: "vaccinations",
};

/** What a record may file from its own sheet, and where it writes. */
export interface RelationEdit {
  /** `/api/medications/{id}/links` and the like. */
  linksPath: string;
  kinds: readonly LinkableKind[];
  /** The record's own date, where the pickers open. */
  anchor: string | null;
  /** Refresh the detail read after a write. */
  onSaved: () => void;
}

interface RelatedProps {
  related: readonly RelatedLink[] | undefined;
  /** Kinds this surface already lists in a block of its own. */
  omitKinds?: readonly RelatedKind[];
  /**
   * The link button and its pickers. The caller mounts the component keyed
   * on the record, so the local selection starts from the server's answer
   * whenever the record changes; a failed write puts the selection back and
   * says so.
   */
  edit?: RelationEdit;
}

/** The chips, the add button and the open picker for one record. */
function useRelatedLinks({ related, omitKinds = [], edit }: RelatedProps) {
  const { t } = useTranslations();
  const format = useFormatters();
  const calendarDate = useCalendarDate();
  const { user } = useAuth();
  const ownerRights = holdsOwnerRights(useRecordCapabilities());

  const direct = useMemo(() => {
    const out = new Map<LinkableKind, RelatedLink[]>();
    for (const row of related ?? []) {
      if (row.via !== "direct" || row.kind === "labResult") continue;
      out.set(row.kind, [...(out.get(row.kind) ?? []), row]);
    }
    return out;
  }, [related]);

  const [selection, setSelection] = useState<
    Partial<Record<LinkableKind, string[]>>
  >({});
  const [picking, setPicking] = useState<LinkableKind | null>(null);
  // A picker stays mounted once opened, so its sheet can animate closed;
  // one that was never opened fetches nothing.
  const [opened, setOpened] = useState<ReadonlySet<LinkableKind>>(new Set());

  const chips: RecordLinkChipData[] = relatedChips(
    t,
    format,
    calendarDate,
    related,
    omitKinds,
  );

  const kinds =
    edit && ownerRights
      ? edit.kinds.filter((kind) => {
          const key = KIND_MODULE[kind];
          return (
            key === null ||
            (user?.modules as Record<string, boolean> | undefined)?.[key] !==
              false
          );
        })
      : [];

  const write = async (kind: LinkableKind, next: string[]) => {
    if (!edit) return;
    const before =
      selection[kind] ?? (direct.get(kind) ?? []).map((row) => row.id);
    setSelection((current) => ({ ...current, [kind]: next }));
    const added = next.filter((id) => !before.includes(id));
    const removed = before.filter((id) => !next.includes(id));
    try {
      if (added.length > 0) {
        await apiPost(edit.linksPath, { targetKind: kind, targetIds: added });
      }
      if (removed.length > 0) {
        await apiDelete(edit.linksPath, {
          targetKind: kind,
          targetIds: removed,
        });
      }
      edit.onSaved();
    } catch (cause) {
      setSelection((current) => ({ ...current, [kind]: before }));
      showErrorToast(t("links.related.saveError"), { cause });
    }
  };

  const add =
    kinds.length > 0 ? (
      <RecordLinkAddButton
        slot="related-links"
        options={kinds.map((kind) => ({
          kind,
          onSelect: () => {
            setOpened((current) => new Set(current).add(kind));
            setPicking(kind);
          },
        }))}
      />
    ) : null;

  const sheets =
    kinds.length > 0 ? (
      <>
        {kinds
          .filter((kind) => opened.has(kind))
          .map((kind) => {
            const known: EntityLinkOption[] = (direct.get(kind) ?? []).map(
              (row) => ({
                id: row.id,
                label: relatedRowLabel(t, row),
                dateLabel: row.date ? format.date(row.date) : null,
                href: row.href,
              }),
            );
            return (
              <RelatedPicker
                key={kind}
                kind={kind}
                selected={
                  selection[kind] ??
                  (direct.get(kind) ?? []).map((row) => row.id)
                }
                onChange={(ids) => void write(kind, ids)}
                anchor={edit?.anchor ?? null}
                known={known}
                open={picking === kind}
                onOpenChange={(open) => setPicking(open ? kind : null)}
              />
            );
          })}
      </>
    ) : null;

  return { chips, add, sheets };
}

/** The row under a field-style label, for a sheet. Nothing when empty. */
export function RelatedRecordsBlock(props: RelatedProps) {
  const { chips, add, sheets } = useRelatedLinks(props);
  return (
    <>
      <RecordLinksRow slot="related-records" chips={chips} add={add} />
      {sheets}
    </>
  );
}

/**
 * The row without its label, for a section whose own heading already says
 * what it is. Nothing when empty.
 */
export function RelatedRecordsList(props: RelatedProps) {
  const { chips, add, sheets } = useRelatedLinks(props);
  return (
    <>
      <RecordLinksRow
        slot="related-records"
        chips={chips}
        add={add}
        labelled={false}
      />
      {sheets}
    </>
  );
}
