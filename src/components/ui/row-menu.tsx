"use client";

import { useState, type ReactNode } from "react";
import { MoreHorizontal, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * The "..." menu of a row or a detail page's head: what else can be done with
 * the thing, then the destructive entry (revoke, forget, delete), last, red
 * and asked about through `ConfirmDialog`. One trigger, one place for a
 * delete: never an open bin beside a pencil.
 */
export function RowMenu({
  label,
  remove,
  slot,
  children,
}: {
  /** The trigger's accessible name, e.g. "Menu for Laptop". */
  label: string;
  remove?: {
    label: string;
    title: string;
    body: string;
    onConfirm: () => void;
    /** One in flight: the item waits instead of sending a second one. */
    pending?: boolean;
  };
  slot: string;
  children?: ReactNode;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="min-h-11 min-w-11 sm:size-9 sm:min-h-9 sm:min-w-9"
            aria-label={label}
            data-testid={`${slot}-menu`}
          >
            <MoreHorizontal className="size-4" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-64 max-w-[calc(100vw-2rem)]"
        >
          {children}
          {remove ? (
            <DropdownMenuItem
              variant="destructive"
              disabled={remove.pending}
              onSelect={() => setConfirming(true)}
              data-testid={`${slot}-revoke`}
            >
              <Trash2 aria-hidden="true" />
              {remove.label}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {remove && confirming ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirming(false);
          }}
          title={remove.title}
          body={remove.body}
          confirmLabel={remove.label}
          destructive
          slot={`${slot}-revoke`}
          onConfirm={() => {
            setConfirming(false);
            remove.onConfirm();
          }}
        />
      ) : null}
    </>
  );
}
