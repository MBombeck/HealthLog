/**
 * The document folder cards (#1617) render only in the person's own record:
 * a delegate and a managed profile's guardian get nothing, because the
 * folder routes resolve the caller's own account and refuse every switch.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "u1", modules: { inboundDocuments: true } },
    isLoading: false,
    isAuthenticated: true,
  }),
}));

type Caps = { inSharedRecord: boolean; canManageDomain: () => boolean };
const OWN: Caps = { inSharedRecord: false, canManageDomain: () => true };
let caps: Caps & Record<string, unknown> = OWN;
vi.mock("@/hooks/use-record-capabilities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-record-capabilities")>()),
  useRecordCapabilities: () => caps,
}));

vi.mock("@/lib/api/api-fetch", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/api-fetch")>(
    "@/lib/api/api-fetch",
  );
  return { ...actual, apiGet: () => new Promise(() => {}) };
});

import type { DocumentFoldersStatusDto } from "@/lib/documents/folders/types";
import { I18nProvider } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";

import { DocumentFoldersCards } from "../document-folders-card";

const STATUS: DocumentFoldersStatusDto = {
  driveAvailable: true,
  serverAvailable: false,
  sources: [],
};

function render(): string {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(queryKeys.documentFolders(), STATUS);
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <I18nProvider initialLocale="en">
        <DocumentFoldersCards />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe("<DocumentFoldersCards>", () => {
  it("renders the Drive card in the person's own record", () => {
    caps = OWN;
    expect(render()).toContain('data-testid="document-folder-card-drive"');
  });

  it("renders nothing for a delegate", () => {
    caps = { inSharedRecord: true, canManageDomain: () => false };
    try {
      expect(render()).toBe("");
    } finally {
      caps = OWN;
    }
  });

  it("renders nothing for a managed profile's guardian", () => {
    caps = {
      inSharedRecord: true,
      recordKind: "managed",
      level: "manage",
      sections: null,
      canManageDomain: () => true,
    };
    try {
      expect(render()).toBe("");
    } finally {
      caps = OWN;
    }
  });
});
