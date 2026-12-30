"use client";

/**
 * "Add" in the Integrations page header. Kept apart from the section so the
 * settings shell can place it without loading the section's code: it only
 * writes `?add=1`, which the section reads to open its sheet.
 */

import { PageAddButton } from "@/components/ui/page-customize";
import { writeUrlState } from "@/lib/url-state";

export function openIntegrationsAdd(open: boolean) {
  writeUrlState((params) => {
    if (open) params.set("add", "1");
    else params.delete("add");
  });
}

export function IntegrationsAddButton() {
  return (
    <PageAddButton
      onClick={() => openIntegrationsAdd(true)}
      data-testid="integrations-add"
    />
  );
}
