/**
 * The sections of a mood entry follow the person's choice.
 *
 * A new entry leaves out what is switched off, in the saved order. An entry
 * that already holds something in a switched-off section shows that section
 * when it is edited, and saving sends back everything it held. The settings
 * card gathers its changes in a draft and writes both lists on Save.
 */
import { expect, it } from "vitest";

import {
  stubFetch,
  type FetchStub,
} from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { EntrySectionsCard } from "@/components/mood/manage/entry-sections-card";
import { useMoodTagManage } from "@/components/mood/manage/use-mood-tag-manage";
import { MoodForm } from "@/components/mood/mood-form";
import { MoodList } from "@/components/mood/mood-list";
import { resolveMoodEntryLayout } from "@/lib/mood/entry-layout";

const LINKED = {
  sleep: { available: false },
  activity: { available: false },
  vitals: { available: false },
  body: { available: true, logged: false, symptoms: [], episodeId: null },
};

type Stored = Parameters<typeof resolveMoodEntryLayout>[0];

function server(stored: Stored): FetchStub {
  return stubFetch()
    .on("GET", "/api/mood/tags", {
      data: { categories: [], ...resolveMoodEntryLayout(stored) },
    })
    .on("GET", "/api/mood/linked-context", { data: LINKED });
}

function hide(...keys: string[]) {
  return keys.map((key) => ({ key, visible: false }));
}

/** The headings of the sections on screen, top to bottom. */
function headings(): string[] {
  return [
    ...document.querySelectorAll('[data-slot="sheet-section-trigger"]'),
  ].map((el) => el.querySelector(".flex-1")?.textContent ?? "");
}

const ENTRY = {
  id: "e",
  date: "2026-10-01",
  mood: "GUT",
  score: 4,
  tags: [],
  tagKeys: [],
  ratedFactors: [],
  // What the face "good" stands for.
  a1: 7,
  a2: null,
  a3: null,
  a4: null,
  a5: null,
  note: null,
  context: null,
  source: "MANUAL",
  tz: "UTC",
  moodLoggedAt: "2026-10-01T08:00:00.000Z",
};

function listing(api: FetchStub, entry: Record<string, unknown>) {
  api
    .on("GET", "/api/mood-entries", {
      data: { entries: [{ ...ENTRY, ...entry }], meta: { total: 1 } },
    })
    .on("PUT", "/api/mood-entries/e", { data: { id: "e" } });
}

it("shows every section of a new entry by default", async () => {
  server({});
  const { screen } = await renderWithApp(<MoodForm />);
  await screen.getByRole("radio", { name: "Good", exact: true }).click();
  await expect
    .poll(headings)
    .toEqual([
      "More tags",
      "State of mind",
      "Work",
      "Contact",
      "Free time",
      "Event",
      "From your other modules",
      "Note & details",
    ]);
});

it("leaves out what is switched off, in the saved order, and reads no other module for it", async () => {
  const api = server({
    entrySections: [
      { key: "details", visible: true },
      ...hide("stateOfMind", "work", "leisure", "linkedDay"),
    ],
  });
  const { screen } = await renderWithApp(<MoodForm />);
  await screen.getByRole("radio", { name: "Good", exact: true }).click();
  await expect
    .poll(headings)
    .toEqual(["More tags", "Note & details", "Contact", "Event"]);
  expect(api.calls("GET", "/api/mood/linked-context")).toHaveLength(0);
});

it("shows every section when the choice cannot be read", async () => {
  stubFetch();
  const { screen } = await renderWithApp(<MoodForm />);
  await screen.getByRole("radio", { name: "Good", exact: true }).click();
  await expect.poll(headings).toContain("Work");
});

it("draws only the sliders that are switched on", async () => {
  server({ entrySliders: hide("a1", "a3", "a5") });
  const { screen } = await renderWithApp(<MoodForm />);
  await screen.getByRole("radio", { name: "Good", exact: true }).click();
  // The face implies a pleasantness; with its slider off the badge must not
  // count an answer nobody can see.
  const trigger = screen.getByRole("button", { name: /^State of mind/ });
  await expect
    .poll(() => trigger.element().textContent?.trim())
    .toBe("State of mind");
  await trigger.click();
  await expect
    .poll(() => document.querySelectorAll('[role="slider"]').length)
    .toBe(2);
});

it("keeps a switched-off section in view for an entry that holds something in it, and saves it back", async () => {
  const api = server({
    entrySections: hide("stateOfMind", "work", "contacts", "details"),
  });
  listing(api, {
    a1: 3,
    a2: 7,
    note: "long day",
    context: { workStatus: "regular", workMinutes: 480 },
  });
  const { screen } = await renderWithApp(<MoodList />);
  const edit = screen.getByRole("button", { name: "Edit" }).first();
  await expect.element(edit).toBeInTheDocument();
  // The list alone reads no catalogue.
  expect(api.calls("GET", "/api/mood/tags")).toHaveLength(0);
  await edit.click();
  await expect.poll(headings).toContain("Work");
  expect(headings()).toContain("State of mind");
  expect(headings()).not.toContain("Contact");
  await expect
    .element(screen.getByRole("textbox", { name: /Note/ }))
    .toHaveValue("long day");

  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() => api.calls("PUT", "/api/mood-entries/e").length)
    .toBe(1);
  expect(api.calls("PUT", "/api/mood-entries/e")[0]!.body).toMatchObject({
    a1: 3,
    a2: 7,
    note: "long day",
    context: { workStatus: "regular", workMinutes: 480 },
  });
});

it("lets a pleasantness that is not on screen follow a changed face", async () => {
  const api = server({ entrySections: hide("stateOfMind", "work") });
  listing(api, {});
  const { screen } = await renderWithApp(<MoodList />);
  await screen.getByRole("button", { name: "Edit" }).first().click();
  await expect.poll(headings).toContain("Contact");
  expect(headings()).not.toContain("State of mind");
  await screen.getByRole("radio", { name: /Bad/ }).first().click();
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() => api.calls("PUT", "/api/mood-entries/e").length)
    .toBe(1);
  expect(api.calls("PUT", "/api/mood-entries/e")[0]!.body).toMatchObject({
    a1: null,
  });
});

it("gathers changes in a draft and writes both lists on Save", async () => {
  const api = stubFetch().on("PUT", "/api/mood/tags/layout", ({ body }) => ({
    data: {
      groupOrder: [],
      placements: {},
      ...resolveMoodEntryLayout(body as Stored),
    },
  }));
  const { screen } = await renderWithApp(
    <EntrySectionsCard catalog={{ categories: [] }} />,
  );
  const save = screen.getByRole("button", { name: "Save", exact: true });
  await expect.element(save).not.toBeInTheDocument();

  await screen.getByRole("switch", { name: "Work" }).click();
  await screen.getByRole("switch", { name: "Work" }).click();
  // Back where it was: no draft.
  await expect.element(save).not.toBeInTheDocument();

  await screen.getByRole("switch", { name: "Work" }).click();
  await screen.getByRole("button", { name: "Work: Move up" }).click();
  expect(api.requests).toHaveLength(0);
  await save.click();
  await expect
    .poll(() => api.calls("PUT", "/api/mood/tags/layout").length)
    .toBe(1);
  const body = api.calls("PUT", "/api/mood/tags/layout")[0]!.body as Required<
    NonNullable<Stored>
  >;
  expect(body.entrySections.slice(0, 2)).toEqual([
    { key: "work", visible: false },
    { key: "stateOfMind", visible: true },
  ]);
  expect(body.entrySliders).toHaveLength(5);
  expect(Object.keys(body).sort()).toEqual(["entrySections", "entrySliders"]);
});

/** The card over the live catalogue read, as the settings page mounts it. */
function LiveEntrySectionsCard() {
  const { data } = useMoodTagManage(true);
  return data ? <EntrySectionsCard catalog={data} /> : null;
}

it("shows what another device saved after a conflict, and the next Save keeps it", async () => {
  let stored: Stored = {};
  let otherDeviceWrote = false;
  const api = stubFetch()
    .on("GET", /^\/api\/mood\/tags\?/, () => ({
      data: { categories: [], ...resolveMoodEntryLayout(stored) },
    }))
    .on("PUT", "/api/mood/tags/layout", ({ body }) => {
      if (otherDeviceWrote) {
        otherDeviceWrote = false;
        return {
          status: 409,
          error: "The layout changed",
          meta: { errorCode: "mood_tag_layout_conflict" },
        };
      }
      stored = body as Stored;
      return {
        data: {
          groupOrder: [],
          placements: {},
          ...resolveMoodEntryLayout(stored),
          updatedAt: "2026-10-01T08:00:00.000Z",
        },
      };
    });
  const { screen } = await renderWithApp(<LiveEntrySectionsCard />);
  const save = screen.getByRole("button", { name: "Save", exact: true });
  const writes = () => api.calls("PUT", "/api/mood/tags/layout");

  await screen.getByRole("switch", { name: "Work" }).click();
  await save.click();
  await expect.poll(() => writes().length).toBe(1);
  await expect.element(save).not.toBeInTheDocument();

  // Elsewhere: Work back on, Contact off.
  stored = { entrySections: hide("contacts") };
  otherDeviceWrote = true;
  await screen.getByRole("switch", { name: "Free time" }).click();
  await save.click();
  await expect.poll(() => writes().length).toBe(2);

  await expect.element(save).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("switch", { name: "Contact" }))
    .not.toBeChecked();
  await expect
    .element(screen.getByRole("switch", { name: "Work" }))
    .toBeChecked();
  await expect
    .element(screen.getByRole("switch", { name: "Free time" }))
    .toBeChecked();

  await screen.getByRole("switch", { name: "Free time" }).click();
  await save.click();
  await expect.poll(() => writes().length).toBe(3);
  const sent = writes()[2]!.body as Required<NonNullable<Stored>>;
  expect(
    sent.entrySections.filter((part) => !part.visible).map((part) => part.key),
  ).toEqual(expect.arrayContaining(["contacts", "leisure"]));
  expect(sent.entrySections.find((part) => part.key === "work")?.visible).toBe(
    true,
  );
});

it("hides the sliders' switches while state of mind is off", async () => {
  stubFetch();
  const { screen } = await renderWithApp(
    <EntrySectionsCard catalog={{ categories: [] }} />,
  );
  await expect
    .poll(() => document.querySelectorAll("[data-slider]").length)
    .toBe(5);
  await screen.getByRole("switch", { name: "State of mind" }).click();
  await expect
    .poll(() => document.querySelectorAll("[data-slider]").length)
    .toBe(0);
});
