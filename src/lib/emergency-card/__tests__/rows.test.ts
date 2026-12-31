import { describe, expect, it } from "vitest";

import type { EmergencyCardView } from "@/lib/emergency-card/card-data";
import { emergencyCardTargets } from "@/lib/emergency-card/edit-targets";
import {
  EMERGENCY_CARD_FIELDS,
  normaliseFields,
} from "@/lib/emergency-card/fields";
import {
  buildOfflineCardHtml,
  escapeHtml,
} from "@/lib/emergency-card/offline-html";
import { emergencyCardRows, splitCardTitle } from "@/lib/emergency-card/rows";

import { readSource } from "@/__tests__/helpers/source-files";

const t = (key: string, vars?: Record<string, string | number>) =>
  vars ? `${key}(${Object.values(vars).join(",")})` : key;

function view(over: Partial<EmergencyCardView>): EmergencyCardView {
  return {
    fields: [],
    name: null,
    bloodType: null,
    allergies: null,
    conditions: null,
    medications: null,
    pregnancy: null,
    implants: null,
    contacts: null,
    advanceDirective: null,
    organDonor: null,
    note: null,
    dateOfBirth: null,
    asOf: "2026-11-21",
    ...over,
  };
}

describe("emergencyCardRows", () => {
  it("shows only the items the card was asked for", () => {
    const rows = emergencyCardRows(
      view({ fields: ["BLOOD_TYPE"], bloodType: "O_NEG", note: "secret" }),
      t,
      "en",
    );
    expect(rows.map((r) => r.key)).toEqual(["BLOOD_TYPE"]);
    expect(rows[0].lines).toEqual(["records.emergency.bloodTypeValues.O_NEG"]);
  });

  it("says an asked-for item holds nothing rather than dropping it", () => {
    const rows = emergencyCardRows(view({ fields: ["ALLERGIES"] }), t, "en");
    expect(rows[0].lines).toEqual(["records.emergency.notRecorded"]);
    expect(rows[0].emphasise).toBe(false);
  });

  it("writes an allergy as substance, quiet grade, reaction", () => {
    const tr = (key: string) =>
      ({
        "records.allergies.severity.SEVERE": "Schwer",
        "records.allergies.severity.MODERATE": "Mittel",
      })[key] ?? key;
    const rows = emergencyCardRows(
      view({
        fields: ["ALLERGIES"],
        allergies: [
          { substance: "Penicillin", severity: "SEVERE", reaction: "Hives" },
          { substance: "Peanuts", severity: "MODERATE", reaction: null },
          { substance: "Latex", severity: null, reaction: "Rash" },
          { substance: "Dust", severity: null, reaction: null },
        ],
      }),
      tr,
      "de",
    );
    expect(rows[0].lines).toEqual([
      "Penicillin (schwer): Hives",
      "Peanuts (mittel)",
      "Latex: Rash",
      "Dust",
    ]);
  });

  it("names the pregnancy week", () => {
    const rows = emergencyCardRows(
      view({
        fields: ["PREGNANCY"],
        pregnancy: {
          state: "PREGNANT",
          gestationalWeeks: 24,
          gestationalDays: 5,
          dueDate: null,
          deliveryDate: null,
          postpartumWeek: null,
        },
      }),
      t,
      "en",
    );
    expect(rows[0].lines[0]).toBe("emergencyCard.pregnantWeek(24,5)");
  });
});

describe("the name", () => {
  it("comes first and becomes the title line when recorded", () => {
    const rows = emergencyCardRows(
      view({
        fields: ["NAME", "BLOOD_TYPE"],
        name: "Alex Example",
        bloodType: "A_POS",
      }),
      t,
      "en",
    );
    expect(rows.map((r) => r.key)).toEqual(["NAME", "BLOOD_TYPE"]);
    const split = splitCardTitle(rows);
    expect(split.title).toBe("Alex Example");
    expect(split.rows.map((r) => r.key)).toEqual(["BLOOD_TYPE"]);
  });

  it("stays a row that says so when asked for and not recorded", () => {
    const split = splitCardTitle(
      emergencyCardRows(view({ fields: ["NAME"] }), t, "en"),
    );
    expect(split.title).toBeNull();
    expect(split.rows[0].lines).toEqual(["records.emergency.notRecorded"]);
  });

  it("is not shown when not asked for", () => {
    const rows = emergencyCardRows(
      view({ fields: ["BLOOD_TYPE"], name: "Alex Example" }),
      t,
      "en",
    );
    expect(splitCardTitle(rows).title).toBeNull();
    expect(JSON.stringify(rows)).not.toContain("Alex Example");
  });

  it("titles the offline copy, escaped", () => {
    const html = buildOfflineCardHtml(
      view({ fields: ["NAME"], name: "Alex <Example>" }),
      t,
      "en",
    );
    expect(html).toContain("<h2>Alex &lt;Example&gt;</h2>");
  });
});

describe("normaliseFields", () => {
  it("puts the ticked items in reading order, each once", () => {
    expect(normaliseFields(["NOTE", "BLOOD_TYPE", "NAME", "NOTE"])).toEqual([
      "NAME",
      "BLOOD_TYPE",
      "NOTE",
    ]);
  });
});

describe("buildOfflineCardHtml", () => {
  it("escapes every value and carries no script", () => {
    const html = buildOfflineCardHtml(
      view({ fields: ["NOTE"], note: '<script>alert("x")</script>' }),
      t,
      "en",
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain(escapeHtml('<script>alert("x")</script>'));
    expect(html).not.toMatch(/https?:\/\//);
  });
});

describe("where the owner edits each line", () => {
  const modules = {
    illness: true,
    medications: true,
    cycle: true,
    coach: true,
  };

  it("links every line to the surface that owns it", () => {
    const targets = emergencyCardTargets({
      conditionEpisodeIds: ["ep1", null],
      medicationIds: ["med1"],
      modules,
    });
    const rows = emergencyCardRows(
      view({
        fields: ["ALLERGIES", "CONDITIONS", "MEDICATIONS", "CONTACTS", "NAME"],
        allergies: [
          { substance: "Penicillin", severity: null, reaction: null },
        ],
        conditions: ["Asthma", "Migraine since childhood"],
        medications: [{ name: "Metformin", dose: "500 mg" }],
        contacts: "Anna\nBen",
        name: "A. Person",
      }),
      t,
      "en",
      targets,
    );
    const by = Object.fromEntries(rows.map((r) => [r.key, r.hrefs]));
    expect(by.ALLERGIES).toEqual(["/settings/anamnesis#allergies"]);
    expect(by.CONDITIONS).toEqual([
      "/illness/ep1",
      "/settings/anamnesis#conditions",
    ]);
    expect(by.MEDICATIONS).toEqual(["/medications/med1"]);
    expect(by.CONTACTS).toEqual([
      "/settings/anamnesis#emergency",
      "/settings/anamnesis#emergency",
    ]);
    expect(by.NAME).toEqual(["/settings/account#profile"]);
    // Every item of the card has a surface while its module is on.
    for (const field of EMERGENCY_CARD_FIELDS) {
      expect(targets.fields[field], field).not.toBeNull();
    }
  });

  it("sends an empty item to where it is filled in", () => {
    const rows = emergencyCardRows(
      view({ fields: ["MEDICATIONS"] }),
      t,
      "en",
      emergencyCardTargets({
        conditionEpisodeIds: [],
        medicationIds: [],
        modules,
      }),
    );
    expect(rows[0].hrefs).toEqual(["/medications"]);
  });

  it("links nothing whose surface is switched off", () => {
    const targets = emergencyCardTargets({
      conditionEpisodeIds: ["ep1", null],
      medicationIds: ["med1"],
      modules: {
        illness: false,
        medications: false,
        cycle: false,
        coach: false,
      },
    });
    expect(targets.conditions).toEqual([null, "/settings/anamnesis"]);
    expect(targets.medications).toEqual([null]);
    expect(targets.fields.PREGNANCY).toBeNull();
    expect(targets.fields.CONDITIONS).toBe("/settings/anamnesis");
  });

  it("gives the read-only renderings no links", () => {
    const rows = emergencyCardRows(
      view({ fields: ["BLOOD_TYPE"], bloodType: "O_NEG" }),
      t,
      "en",
    );
    expect(rows[0].hrefs).toBeUndefined();
    // The public read and the files built for carrying never ask for them.
    for (const [file, anchor] of [
      ["src/lib/emergency-card/serve.ts", "loadEmergencyCard("],
      ["src/lib/emergency-card/offline-html.ts", "emergencyCardRows("],
      ["src/lib/emergency-card/wallet-pdf.ts", "emergencyCardRows("],
      ["src/app/e/[token]/route.ts", "export"],
    ] as const) {
      const text = readSource(file, anchor);
      expect(text, file).not.toMatch(/loadOwnerEmergencyCard|targets/);
    }
  });
});

describe("phone numbers in the offline copy and behind the QR code", () => {
  it("links the contacts' numbers and nothing else", () => {
    const html = buildOfflineCardHtml(
      view({
        fields: ["CONTACTS", "NOTE"],
        contacts: 'Sam "S" <b>, 030 1234567\nRiver, born 01.02.1980',
        note: "Ward 0301234567",
      }),
      t,
      "en",
    );
    expect(html).toContain(
      'Sam &quot;S&quot; &lt;b&gt;, <a href="tel:0301234567">030 1234567</a>',
    );
    expect(html.match(/<a /g)).toHaveLength(1);
    // The phone's own detection would link the birth date.
    expect(html).toContain('name="format-detection" content="telephone=no"');
    expect(html).not.toContain("<script");
  });
});
