import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { arrangeResults } from "@/components/command-palette/command-palette";
import {
  buildPaletteIndex,
  tasksBeforeSwitches,
  type PaletteIndexInput,
} from "@/components/command-palette/build-index";
import { rankEntries } from "@/lib/command-palette/rank";

import { locales } from "@/lib/i18n/config";

import enMessages from "../../../../messages/en.json";

const t = (key: string) => key;

function index(over: Partial<PaletteIndexInput> = {}) {
  return buildPaletteIndex({
    t,
    modules: {},
    navModules: {},
    inSharedRecord: false,
    sections: null,
    isAdmin: false,
    settingsListed: () => true,
    canCapture: true,
    moduleToggles: [
      { key: "mood", enabled: true },
      { key: "timeline", enabled: false },
    ],
    ...over,
  });
}

const ids = (entries: ReturnType<typeof index>) => entries.map((e) => e.id);

describe("buildPaletteIndex — modules", () => {
  it("a switched-off module takes its page, its Insights page and its cards along", () => {
    const off = { mood: false, timeline: false, environment: false };
    const entries = ids(index({ modules: off, navModules: off }));
    expect(entries).not.toContain("nav:/mood");
    expect(entries).not.toContain("nav:/timeline");
    expect(entries).not.toContain("insights:mood");
    expect(entries).not.toContain("settings:notifications#mood-reminder");
    // The page stays: its first row is the switch that turns it on again.
    expect(entries).toContain("settings:environment");
    expect(entries).not.toContain("settings:environment#home-location");
  });

  it("and they come back while it is on", () => {
    const on = { mood: true, timeline: true, environment: true };
    const entries = ids(index({ modules: on, navModules: on }));
    expect(entries).toContain("nav:/mood");
    expect(entries).toContain("nav:/timeline");
    expect(entries).toContain("insights:mood");
    expect(entries).toContain("insights:sleep");
    expect(entries).toContain("settings:notifications#mood-reminder");
    expect(entries).toContain("settings:environment#home-location");
  });

  it("a layout sub-page follows its module", () => {
    expect(ids(index({ modules: { labs: false } }))).not.toContain(
      "settings:layout/labs",
    );
    expect(ids(index({ modules: { labs: true } }))).toContain(
      "settings:layout/labs",
    );
  });

  it("the Coach page and action follow the capability folded into the nav map", () => {
    const without = ids(index({ navModules: { coach: false } }));
    expect(without).not.toContain("nav:/coach");
    expect(without).not.toContain("action:coach");
    const withIt = ids(index({ navModules: { coach: true } }));
    expect(withIt).toContain("nav:/coach");
    expect(withIt).toContain("action:coach");
  });

  it("finds a switch by the Modules page and by the page it moved to", () => {
    const entries = index({
      moduleToggles: [
        { key: "coach", enabled: true },
        { key: "sleep", enabled: true },
      ],
    });
    const words = (id: string) => entries.find((e) => e.id === id)?.keywords;
    expect(words("module:coach")).toEqual(
      expect.arrayContaining([
        "settings.sections.modules.title",
        "settings.sections.ai.title",
      ]),
    );
    expect(words("module:sleep")).toContain("nav.measurements");
  });

  it("leads to the doctor report's switch, which asks, instead of turning it off", () => {
    const run = (enabled: boolean) =>
      index({ moduleToggles: [{ key: "doctorReport", enabled }] }).find(
        (e) => e.id === "module:doctorReport",
      )?.run;
    expect(run(true)).toEqual({
      kind: "href",
      href: "/settings/health-record#module-doctorReport",
    });
    expect(run(false)).toMatchObject({ kind: "module", enabled: false });
  });

  it("offers the switches it is given, with their state", () => {
    const toggles = index().filter((e) => e.group === "modules");
    expect(toggles.map((e) => e.run)).toEqual([
      { kind: "module", module: "mood", enabled: true },
      { kind: "module", module: "timeline", enabled: false },
    ]);
  });
});

describe("buildPaletteIndex — admin", () => {
  it("lists the admin pages for an admin only", () => {
    expect(ids(index()).some((id) => id.startsWith("admin:"))).toBe(false);
    const admin = index({ isAdmin: true }).filter((e) =>
      e.id.startsWith("admin:"),
    );
    expect(admin.length).toBeGreaterThan(5);
    expect(admin[0]?.run).toEqual({
      kind: "href",
      href: `/admin/${admin[0]?.id.slice("admin:".length)}`,
    });
  });
});

describe("buildPaletteIndex — a shared record", () => {
  const shared = (over: Partial<PaletteIndexInput> = {}) =>
    index({
      inSharedRecord: true,
      isAdmin: true,
      moduleToggles: [],
      settingsListed: (slug) => slug === "anamnesis",
      ...over,
    });

  it("offers only the doors sharing opens", () => {
    const entries = ids(shared());
    expect(entries).toContain("nav:/");
    expect(entries).not.toContain("nav:/insights");
    expect(entries).not.toContain("nav:/coach");
    expect(entries).not.toContain("nav:/notifications");
    expect(entries.some((id) => id.startsWith("insights:"))).toBe(false);
  });

  it("never the account around it: no admin, no cards, no switches, no backup", () => {
    const entries = ids(shared());
    expect(entries.some((id) => id.startsWith("admin:"))).toBe(false);
    expect(entries.some((id) => id.includes("#"))).toBe(false);
    expect(entries.some((id) => id.startsWith("module:"))).toBe(false);
    expect(entries).not.toContain("action:backup");
    expect(entries).not.toContain("action:coach");
  });

  it("lists the Settings pages the record lists, and those only", () => {
    const settings = shared().filter((e) => e.group === "settings");
    expect(settings.map((e) => e.id)).toEqual(["settings:anamnesis"]);
  });

  it("keeps the Coach page of a managed profile whose Coach is off", () => {
    const coachPage = (recordKind: "managed" | "shared") =>
      ids(
        shared({
          modules: { coach: false },
          settingsListed: () => true,
          record: { recordKind, level: "manage" },
        }),
      ).includes("settings:coach");
    expect(coachPage("managed")).toBe(true);
    expect(coachPage("shared")).toBe(false);
  });

  it("drops the add action when the grant cannot write", () => {
    expect(ids(shared({ canCapture: false }))).not.toContain("action:capture");
  });
});

describe("buildPaletteIndex — links", () => {
  it("a card links to its section with its anchor", () => {
    const passkeys = index().find((e) => e.id === "settings:security#passkeys");
    expect(passkeys?.run).toEqual({
      kind: "href",
      href: "/settings/security#passkeys",
    });
    expect(passkeys?.hint).toBe("settings.sections.security.title");
  });

  it("every id is unique", () => {
    const all = ids(index({ isAdmin: true }));
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("palette ranking — a task word lands on the task", () => {
  // The real English titles, so the switch is "Doctor report" as on screen.
  const en = enMessages as unknown as Record<string, unknown>;
  const translate = (key: string) => {
    let node: unknown = en;
    for (const part of key.split(".")) {
      node = (node as Record<string, unknown> | undefined)?.[part];
    }
    return typeof node === "string" ? node : key;
  };
  const entries = index({
    t: translate,
    moduleToggles: [{ key: "doctorReport", enabled: true }],
  });

  it.each([
    "doctor",
    "report",
    "arztbericht",
    "pdf",
    "bericht",
    "doctor report",
  ])("%s opens the page that generates the doctor report first", (query) => {
    const [first] = tasksBeforeSwitches(rankEntries(query, entries));
    expect(first?.id).toBe("settings:health-record");
  });

  it("keeps the switch reachable, after every other hit", () => {
    const hits = tasksBeforeSwitches(rankEntries("doctor report", entries));
    const switchAt = hits.findIndex((e) => e.id === "module:doctorReport");
    expect(switchAt).toBe(hits.length - 1);
    expect(switchAt).toBeGreaterThan(0);
  });
});

/** What renamed pages were called before, per language. */
const OLD_NAMES: Record<string, { account: string; ai: string }> = {
  de: { account: "Konto", ai: "KI-Anbieter" },
  en: { account: "Account", ai: "AI provider" },
  es: { account: "Cuenta", ai: "Proveedor de IA" },
  fr: { account: "Compte", ai: "Fournisseur d'IA" },
  it: { account: "Account", ai: "Provider IA" },
  ko: { account: "계정", ai: "AI 제공자" },
  nl: { account: "Account", ai: "AI-provider" },
  pl: { account: "Konto", ai: "Dostawca AI" },
  "pt-BR": { account: "Conta", ai: "Provedor de IA" },
  ru: { account: "Аккаунт", ai: "Провайдер ИИ" },
  tr: { account: "Hesap", ai: "Yapay zekâ sağlayıcısı" },
  "zh-CN": { account: "账户", ai: "AI 提供商" },
};

describe.each(locales)("palette ranking in %s", (locale) => {
  const bundle: unknown = JSON.parse(
    readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
  );
  const translate = (key: string) => {
    const text = key
      .split(".")
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        bundle,
      );
    return typeof text === "string" ? text : key;
  };
  const entries = index({ t: translate, isAdmin: true });
  const first = (query: string) =>
    arrangeResults(query, entries, [])[0]?.entries[0]?.id;

  it("finds a renamed page first by its old name", () => {
    expect(first(OLD_NAMES[locale]!.account)).toBe("settings:account");
    expect(first(OLD_NAMES[locale]!.ai)).toBe("settings:ai");
  });

  it("puts the person's AI page before the operator's", () => {
    const hits = arrangeResults(
      translate("settings.sections.ai.title"),
      entries,
      [],
    ).flatMap((section) => section.entries.map((entry) => entry.id));
    expect(hits[0]).toBe("settings:ai");
    expect(hits).toContain("admin:coach");
  });
});
