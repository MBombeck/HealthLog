/**
 * #1430 — the leaflet surfaces on the web: the detail section ("Find
 * leaflet", the saved "Official leaflet", the disclaimer) and the two items
 * on the medication card's menu. SSR, like the other medication sections:
 * the markup pins the hrefs, `target`, `rel` and the stable data attributes.
 */
import type { ReactNode } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import {
  buildLeafletSearch,
  type MedicineRegistryChoice,
} from "@/lib/medications/leaflet-registries";

const state = vi.hoisted(() => ({
  registry: "PL" as string,
  canManage: true,
  inSharedRecord: false,
  documentsOn: true,
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: {
      medicineRegistry: state.registry,
      modules: { inboundDocuments: state.documentsOn },
    },
    isAuthenticated: true,
  }),
}));

vi.mock("@/hooks/use-record-capabilities", () => ({
  useRecordCapabilities: () => ({
    canManageDomain: () => state.canManage,
    inSharedRecord: state.inSharedRecord,
  }),
}));

const vault = vi.hoisted(() => ({
  upload: vi.fn(),
  post: vi.fn(),
}));
vi.mock("@/components/documents/vault-upload", () => ({
  uploadToVault: vault.upload,
}));
vi.mock("@/lib/api/api-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/api-fetch")>()),
  apiPost: vault.post,
}));

// The menu's content only mounts when open; render it flat so the items can
// be read from the markup.
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <div data-slot="medication-card-menu">{children}</div>
  ),
  DropdownMenuItem: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

// The "More" popover only mounts its content when open; render it flat too.
vi.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  PopoverContent: ({ children }: { children: ReactNode }) => (
    <div data-slot="medication-leaflet-more-content">{children}</div>
  ),
}));

import { MedicationLeafletRow } from "@/components/medications/detail/medication-leaflet-section";
import { fileLeafletPdf } from "@/components/medications/detail/medication-leaflet-pdf";
import { MedicationCardMenu } from "@/components/medications/medication-card-menu";

const SAVED =
  "https://rejestry.ezdrowie.gov.pl/api/rpl/medicinal-products/1/leaflet";

function render(node: ReactNode): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider initialLocale="en">{node}</I18nProvider>
    </QueryClientProvider>,
  );
}

function anchor(html: string, slot: string): string {
  const match = new RegExp(`<a[^>]*data-slot="${slot}"[^>]*>`).exec(html);
  expect(match, `no <a data-slot="${slot}">`).not.toBeNull();
  return match![0];
}

beforeEach(() => {
  state.registry = "PL";
  state.canManage = true;
  state.inSharedRecord = false;
  state.documentsOn = true;
  vault.upload.mockReset();
  vault.post.mockReset();
});

describe("MedicationLeafletRow", () => {
  const medication = {
    id: "med-1",
    name: "Ramipril",
    dose: "5mg",
    leafletUrl: null,
  };

  it("opens the server-built registry search in a new tab", () => {
    const search = buildLeafletSearch("AU", medication);
    const html = render(
      <MedicationLeafletRow
        medication={{ ...medication, leafletSearch: search }}
      />,
    );
    const link = anchor(html, "medication-leaflet-find-link");
    expect(link).toContain(
      'href="https://www.tga.gov.au/resources/artg?keywords=Ramipril%205%20mg"',
    );
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(link).toContain('data-registry="AU"');
    expect(link).toContain('data-prefill="nameAndStrength"');
    expect(html).toContain('data-slot="medication-leaflet-disclaimer"');
    expect(html).toContain("national medicine registry");
  });

  it("builds no search of its own when the read carried none", () => {
    // The account has a registry; the server is still the one builder.
    const html = render(<MedicationLeafletRow medication={medication} />);
    expect(html).not.toContain("medication-leaflet-find-link");
  });

  it("asks the person to search on a registry that takes nothing from the address", () => {
    const html = render(
      <MedicationLeafletRow
        medication={{
          ...medication,
          leafletSearch: buildLeafletSearch("DE", medication),
        }}
      />,
    );
    expect(anchor(html, "medication-leaflet-find-link")).toContain(
      'href="https://portal.bfarm.de/amguifree/"',
    );
    expect(html).toContain('data-slot="medication-leaflet-search-hint"');
    expect(html).toContain("Ramipril");
    expect(html).toContain("BfArM AMIce");
  });

  it("offers the registry choice in place when none is chosen", () => {
    const html = render(
      <MedicationLeafletRow
        medication={{ ...medication, leafletSearch: null }}
      />,
    );
    expect(html).not.toContain("medication-leaflet-find-link");
    expect(html).toContain('data-slot="medication-leaflet-no-registry"');
    // The select itself, not a link into Settings: no dead end.
    expect(html).toContain('data-slot="medicine-registry-select"');
    expect(html).toContain("Choose a registry");
  });

  it("shows the saved leaflet as an external link only", () => {
    const html = render(
      <MedicationLeafletRow
        medication={{ ...medication, leafletUrl: SAVED, leafletSearch: null }}
      />,
    );
    const link = anchor(html, "medication-leaflet-saved-link");
    expect(link).toContain(`href="${SAVED}"`);
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(html).toContain("Official leaflet");
    expect(html).not.toMatch(/<iframe|<embed|<object/);
    expect(html).toContain('data-slot="medication-leaflet-edit"');
    expect(html).toContain('data-slot="medication-leaflet-remove"');
  });

  it("keeps the saved link readable but not editable without manage access", () => {
    state.canManage = false;
    const html = render(
      <MedicationLeafletRow
        medication={{ ...medication, leafletUrl: SAVED, leafletSearch: null }}
      />,
    );
    expect(html).toContain('data-slot="medication-leaflet-saved-link"');
    expect(html).not.toContain('data-slot="medication-leaflet-edit"');
    expect(html).not.toContain('data-slot="medication-leaflet-remove"');
  });
});

describe("MedicationCardMenu leaflet items", () => {
  function menu(registry: MedicineRegistryChoice, leafletUrl: string | null) {
    return render(
      <MedicationCardMenu
        onEdit={() => {}}
        onOpenHistory={() => {}}
        leaflet={{
          leafletUrl,
          leafletSearch: buildLeafletSearch(registry, {
            name: "Ramipril",
            dose: "5mg",
          }),
        }}
      />,
    );
  }

  it("offers the saved leaflet and the registry search, both in a new tab", () => {
    const html = menu("US", SAVED);
    const saved = anchor(html, "medication-card-menu-leaflet-saved");
    expect(saved).toContain(`href="${SAVED}"`);
    expect(saved).toContain('rel="noopener noreferrer"');
    const find = anchor(html, "medication-card-menu-leaflet-find");
    expect(find).toContain(
      'href="https://dailymed.nlm.nih.gov/dailymed/search.cfm?labeltype=all&amp;query=Ramipril"',
    );
    expect(find).toContain('target="_blank"');
  });

  it("reads the list row's search, not the account's registry", () => {
    const html = render(
      <MedicationCardMenu
        onEdit={() => {}}
        onOpenHistory={() => {}}
        leaflet={{ leafletUrl: null }}
      />,
    );
    expect(html).not.toContain("medication-card-menu-leaflet-find");
  });

  it("offers neither without a saved link or a registry", () => {
    const html = menu("NONE", null);
    expect(html).not.toContain("medication-card-menu-leaflet-saved");
    expect(html).not.toContain("medication-card-menu-leaflet-find");
  });
});

describe("leaflet PDF into Documents", () => {
  const medication = { id: "med-1", name: "Ramipril", dose: "5mg" };

  it("offers the PDF beside the link for someone who manages their own record", () => {
    const html = render(<MedicationLeafletRow medication={medication} />);
    expect(html).toContain('data-slot="medication-leaflet-pdf"');
    expect(html).toContain('accept="application/pdf"');
  });

  it("offers no PDF without manage access, inside a shared record, or with Documents off", () => {
    state.canManage = false;
    expect(
      render(<MedicationLeafletRow medication={medication} />),
    ).not.toContain('data-slot="medication-leaflet-pdf"');
    state.canManage = true;
    state.inSharedRecord = true;
    expect(
      render(<MedicationLeafletRow medication={medication} />),
    ).not.toContain('data-slot="medication-leaflet-pdf"');
    state.inSharedRecord = false;
    state.documentsOn = false;
    expect(
      render(<MedicationLeafletRow medication={medication} />),
    ).not.toContain('data-slot="medication-leaflet-pdf"');
  });

  it("uploads the PDF and files it against the medication", async () => {
    vault.upload.mockResolvedValue({ ok: true, document: { id: "doc-9" } });
    vault.post.mockResolvedValue({ changed: 1, unknown: [] });
    const file = new File(["%PDF"], "leaflet.pdf", { type: "application/pdf" });

    await expect(
      fileLeafletPdf(file, "med 1", "Leaflet: Ramipril"),
    ).resolves.toBe("doc-9");
    expect(vault.upload).toHaveBeenCalledWith(file, {
      kind: "OTHER",
      title: "Leaflet: Ramipril",
    });
    expect(vault.post).toHaveBeenCalledWith("/api/medications/med%201/links", {
      targetKind: "document",
      targetIds: ["doc-9"],
    });
  });

  it("files a PDF the vault already holds instead of failing", async () => {
    vault.upload.mockResolvedValue({
      ok: false,
      reason: "duplicate",
      existingId: "doc-1",
    });
    vault.post.mockResolvedValue({ changed: 1, unknown: [] });
    const file = new File(["%PDF"], "leaflet.pdf", { type: "application/pdf" });
    await expect(fileLeafletPdf(file, "med-1", "x")).resolves.toBe("doc-1");
    expect(vault.post).toHaveBeenCalledTimes(1);
  });

  it("files nothing when the upload is refused", async () => {
    vault.upload.mockResolvedValue({ ok: false, reason: "fileTooLarge" });
    const file = new File(["%PDF"], "leaflet.pdf", { type: "application/pdf" });
    await expect(fileLeafletPdf(file, "med-1", "x")).rejects.toThrow();
    expect(vault.post).not.toHaveBeenCalled();
  });
});
