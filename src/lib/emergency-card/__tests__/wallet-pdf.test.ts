/**
 * The wallet card's note on a shortened card points at the QR code only when
 * the card carries one.
 */
import { describe, expect, it } from "vitest";

import type { EmergencyCardView } from "@/lib/emergency-card/card-data";
import { EMERGENCY_CARD_FIELDS } from "@/lib/emergency-card/fields";
import { buildWalletCardPdf } from "@/lib/emergency-card/wallet-pdf";
import { readPdfText } from "@/lib/documents/pdfjs";
import { getServerTranslator } from "@/lib/i18n/server-translator";

const LONG: EmergencyCardView = {
  fields: [...EMERGENCY_CARD_FIELDS],
  name: null,
  bloodType: null,
  allergies: null,
  conditions: null,
  medications: Array.from({ length: 40 }, (_, i) => ({
    name: `Medication number ${i}`,
    dose: "10 mg twice a day",
  })),
  pregnancy: null,
  implants: null,
  contacts: null,
  advanceDirective: null,
  organDonor: null,
  note: null,
  dateOfBirth: null,
  asOf: "2026-11-24",
};

async function keysFor(linkUrl: string | null) {
  const keys: string[] = [];
  const bytes = await buildWalletCardPdf({
    view: LONG,
    t: (key) => {
      keys.push(key);
      return key;
    },
    locale: "en",
    linkUrl,
  });
  expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
  return keys;
}

describe("buildWalletCardPdf", () => {
  it("says the full card is behind the code on a shortened card with one", async () => {
    const keys = await keysFor(`https://h.example/e/hlm_${"a".repeat(48)}`);
    expect(keys).toContain("emergencyCard.wallet.cut");
    expect(keys).not.toContain("emergencyCard.wallet.cutNoCode");
  });

  it("never points at a code the card does not carry", async () => {
    const keys = await keysFor(null);
    expect(keys).toContain("emergencyCard.wallet.cutNoCode");
    expect(keys).not.toContain("emergencyCard.wallet.cut");
    expect(keys).not.toContain("emergencyCard.wallet.scan");
  });

  it("prints Turkish headings with the Turkish capitals and letters", async () => {
    const bytes = await buildWalletCardPdf({
      view: {
        ...LONG,
        name: "Işıl Çağlayan Öztürk",
        medications: [{ name: "Göz damlası ğışçöü", dose: "2 damla" }],
      },
      t: getServerTranslator("tr").t,
      locale: "tr",
      linkUrl: null,
    });
    const text = await readPdfText(bytes);
    expect(text).toContain("İLAÇLAR");
    expect(text).not.toContain("ILAÇLAR");
    expect(text).toContain("Işıl Çağlayan Öztürk");
    expect(text).toContain("Göz damlası ğışçöü");
  });
});
