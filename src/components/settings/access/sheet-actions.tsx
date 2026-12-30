"use client";

import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { ActionPair } from "@/components/ui/action-pair";

/**
 * The action pair of a form that sits in a sheet: it stands in the sheet's
 * footer (`slot`, a lone `<div>` the sheet hands down) and falls back to the
 * end of the form. A submit button names its form (`form={id}`), because the
 * portal takes it out of the form's own markup.
 */
export function SheetActions({
  slot,
  children,
}: {
  slot: HTMLElement | null;
  children: ReactNode;
}) {
  const pair = <ActionPair>{children}</ActionPair>;
  return slot ? createPortal(pair, slot) : pair;
}
