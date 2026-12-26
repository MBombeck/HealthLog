/**
 * Logging a side effect in a real browser: the picker is the list the server
 * sent, for every medication.
 *
 *   - A tablet's ten entries show at once, without a category to pick first,
 *     and Save posts the entry, the severity and the note.
 *   - Other needs its text: Save without one says so and sends nothing.
 *   - An injection's site group stands under its own name beside them.
 *   - GLP-1 keeps its groups behind the category menu, General last.
 *   - An entry this page has never heard of is offered and sent as it came.
 *
 * All data invented.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  stubFetch,
  type FetchStub,
} from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import en from "../../../../messages/en.json";
import {
  resolveSideEffectTaxonomy,
  type SideEffectTaxonomy,
} from "@/lib/medications/side-effects/resolve-taxonomy";
import { SideEffectsSection } from "../side-effects-section";

const PATH = "/api/medications/med-1/side-effects";

function t(key: string): string {
  let node: unknown = en;
  for (const part of key.split(".")) {
    node = (node as Record<string, unknown>)[part];
  }
  return node as string;
}

const taxonomyOf = (treatmentClass: string, deliveryForm: string) =>
  resolveSideEffectTaxonomy({ treatmentClass, deliveryForm }, t);

let api: FetchStub;

beforeEach(() => {
  api = stubFetch().on("POST", PATH, { status: 201, data: {} });
});

async function openSheet(taxonomy: SideEffectTaxonomy) {
  api.on("GET", PATH, {
    data: { items: [], meta: { total: 0 }, taxonomy },
    meta: { truncated: false, limit: 50 },
  });
  await renderWithApp(<SideEffectsSection medicationId="med-1" />);
  await userEvent.click(page.getByRole("button", { name: "Log" }));
  await expect.element(page.getByRole("dialog")).toBeVisible();
}

const symptoms = () =>
  page
    .getByRole("radiogroup", { name: "Symptom" })
    .getByRole("radio")
    .elements()
    .map((el) => el.textContent);

const save = () => userEvent.click(page.getByRole("button", { name: "Save" }));

describe("logging a side effect", () => {
  it("offers a tablet's ten entries at once and posts the picked one", async () => {
    await openSheet(taxonomyOf("GENERIC", "ORAL"));
    expect(symptoms()).toEqual([
      "Nausea",
      "Vomiting",
      "Diarrhea",
      "Constipation",
      "Abdominal pain",
      "Dizziness",
      "Low energy",
      "Headache",
      "Skin reaction",
      "Other",
    ]);
    expect(page.getByRole("combobox").elements()).toHaveLength(0);

    await userEvent.click(page.getByRole("radio", { name: "Skin reaction" }));
    await userEvent.click(page.getByRole("radio", { name: "Moderate" }));
    await userEvent.fill(page.getByLabelText("Notes (optional)"), "Left arm");
    await save();

    await expect.poll(() => api.calls("POST", PATH).length).toBe(1);
    expect(api.calls("POST", PATH)[0]!.body).toEqual({
      entry: "SKIN_REACTION",
      severity: 2,
      notes: "Left arm",
    });
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    // The list is read again, so the new entry shows.
    await expect.poll(() => api.calls("GET", PATH).length).toBe(2);
  });

  it("asks for the text of Other and sends nothing without it", async () => {
    await openSheet(taxonomyOf("GENERIC", "ORAL"));
    await userEvent.click(page.getByRole("radio", { name: "Other" }));
    await userEvent.click(page.getByRole("radio", { name: "Mild" }));
    const note = page.getByRole("textbox", { name: "Notes", exact: true });
    await userEvent.fill(note, "   ");
    await save();

    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Write a note for this entry.");
    expect(api.calls("POST", PATH)).toHaveLength(0);

    await userEvent.fill(note, "Dry mouth");
    await save();
    await expect.poll(() => api.calls("POST", PATH).length).toBe(1);
    expect(api.calls("POST", PATH)[0]!.body).toMatchObject({
      entry: "OTHER",
      notes: "Dry mouth",
    });
  });

  it("names the injection-site group beside the common entries", async () => {
    await openSheet(taxonomyOf("GENERIC", "INJECTION"));
    expect(symptoms()).toHaveLength(14);
    await expect
      .element(page.getByText("Injection site", { exact: true }))
      .toBeVisible();
  });

  it("keeps the GLP-1 groups behind the category menu", async () => {
    await openSheet(taxonomyOf("GLP1", "INJECTION"));
    expect(symptoms()).toEqual([
      "Nausea",
      "Vomiting",
      "Diarrhea",
      "Constipation",
      "Abdominal pain",
    ]);
    await userEvent.click(page.getByRole("combobox", { name: "Category" }));
    await expect.poll(() => page.getByRole("option").elements().length).toBe(6);
    await userEvent.click(page.getByRole("option", { name: "Cognitive" }));
    await expect.poll(symptoms).toContain("Brain fog");
  });

  it("offers and sends an entry it does not know", async () => {
    const taxonomy = taxonomyOf("GENERIC", "ORAL");
    taxonomy.groups[0]!.entries.push({
      entry: "ADDED_LATER",
      label: "Added later",
      noteRequired: false,
    } as unknown as SideEffectTaxonomy["groups"][number]["entries"][number]);
    await openSheet(taxonomy);
    await userEvent.click(page.getByRole("radio", { name: "Added later" }));
    await userEvent.click(
      page.getByRole("radio", { name: "Severe", exact: true }),
    );
    await save();
    await expect.poll(() => api.calls("POST", PATH).length).toBe(1);
    expect(api.calls("POST", PATH)[0]!.body).toMatchObject({
      entry: "ADDED_LATER",
      severity: 4,
    });
  });
});
