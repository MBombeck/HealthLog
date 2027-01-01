"use client";

import { useState, type RefObject } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Trash2, Upload } from "lucide-react";

import { useContextLinks } from "@/components/layout/context-links";
import { Button } from "@/components/ui/button";
import { ListItem } from "@/components/ui/list-row";
import {
  PageCustomizeButton,
  PageCustomizeGroup,
  PageCustomizeSheet,
} from "@/components/ui/page-customize";
import { RowValue } from "@/components/ui/row-value";
import { useTranslations } from "@/lib/i18n/context";
import { withSettingsOrigin } from "@/lib/navigation/settings-origin";

import { ImportFromSourceButton } from "../sources/import-from-source-button";
import { useDocumentUsage } from "./use-document-usage";

/**
 * "Seite anpassen" for the vault. Anzeige: how the vault lays its documents
 * out (the caller's own settings, so never inside somebody else's record).
 * Daten: the scheduled doctor report the vault's documents feed, which lives
 * in the health record's settings; the row leads there.
 */
function DocumentsCustomizeSheet({
  open,
  onOpenChange,
  inSharedRecord,
  dataLinks,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  inSharedRecord: boolean;
  dataLinks: ReturnType<typeof useContextLinks>;
}) {
  const { t } = useTranslations();
  const pathname = usePathname();
  return (
    <PageCustomizeSheet open={open} onOpenChange={onOpenChange}>
      {!inSharedRecord ? (
        <PageCustomizeGroup group="display">
          <ListItem
            data-slot="documents-customize"
            title={t("documents.customize")}
            href={withSettingsOrigin("/settings/layout/documents", pathname)}
            trailing={<RowValue chevron />}
          />
        </PageCustomizeGroup>
      ) : null}
      {dataLinks.length > 0 ? (
        <PageCustomizeGroup group="data">
          {dataLinks.map((link) => (
            <ListItem
              key={link.surface}
              data-slot="documents-customize-link"
              data-surface={link.surface}
              title={t(link.labelKey)}
              href={link.href}
              trailing={<RowValue chevron />}
            />
          ))}
        </PageCustomizeGroup>
      ) : null}
    </PageCustomizeSheet>
  );
}

/**
 * The page header's actions (null when none applies): the wrench (the
 * display settings and the report schedule, see `DocumentsCustomizeSheet`),
 * the way into Recently deleted (only while something is in it), the source
 * import and the upload button, which an empty vault's empty state carries
 * instead.
 */
export function VaultPageActions({
  canManageDocuments,
  inSharedRecord,
  hideUpload,
  uploadInputRef,
}: {
  canManageDocuments: boolean;
  inSharedRecord: boolean;
  hideUpload: boolean;
  uploadInputRef: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useTranslations();
  const [customizeOpen, setCustomizeOpen] = useState(false);
  // The report schedule decides for itself whether a shared record shows it.
  const dataLinks = useContextLinks("/documents");
  const showWrench = !inSharedRecord || dataLinks.length > 0;
  // The vault's own usage read (shared key): how many sit in Recently
  // deleted. The way in shows only above zero.
  const deletedCount = useDocumentUsage(true).data?.deletedCount ?? 0;
  if (!showWrench && !canManageDocuments) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {/* The wrench left of the primary action, as on every domain page. */}
      {showWrench ? (
        <>
          <PageCustomizeButton onClick={() => setCustomizeOpen(true)} />
          <DocumentsCustomizeSheet
            open={customizeOpen}
            onOpenChange={setCustomizeOpen}
            inSharedRecord={inSharedRecord}
            dataLinks={dataLinks}
          />
        </>
      ) : null}
      {/* Quiet, like the wrench, and only while there is something to
        bring back: deleted documents wait there for 30 days. On a phone
        the icon and the count; the words from `sm` up. A managed
        profile's guardian restores too; an adult's delegate is offered no
        way in (and the server counts nothing for them). */}
      {canManageDocuments && deletedCount > 0 ? (
        <Button
          asChild
          variant="ghost"
          size="sm"
          className="min-h-11 min-w-11 gap-1.5 sm:min-h-9 sm:min-w-9"
        >
          <Link
            href="/documents/deleted"
            aria-label={t("documents.trash.entryLabel", {
              count: deletedCount,
            })}
            data-slot="documents-recently-deleted"
          >
            <Trash2 className="size-4" aria-hidden />
            <span className="hidden sm:inline">
              {t("documents.trash.title")}
            </span>
            <span className="tabular-nums">({deletedCount})</span>
          </Link>
        </Button>
      ) : null}
      {canManageDocuments ? (
        <>
          {/* Renders only with a connected Paperless-ngx or Papra. */}
          <ImportFromSourceButton className="min-h-11 sm:min-h-9" />
          {/* An empty vault's empty state carries the upload. */}
          {hideUpload ? null : (
            <Button
              className="min-h-11 sm:min-h-9"
              onClick={() => uploadInputRef.current?.click()}
            >
              <Upload className="size-4" aria-hidden />
              {t("documents.pageUpload")}
            </Button>
          )}
        </>
      ) : null}
    </div>
  );
}
