/**
 * GAD-7, Turkish: a validated translation, reproduced word for word.
 */
import type { InstrumentWording } from "../types";

const wording: InstrumentWording = {
  validated: true,
  source:
    'Pfizer Inc., GAD-7, official translation "Turkish for Turkey", read from https://www.phqscreeners.com/images/sites/g/files/g10060481/f/201412/GAD7_Turkish%20for%20Turkey.pdf. Developed by Drs. Robert L. Spitzer, Janet B.W. Williams, Kurt Kroenke and colleagues, with an educational grant from Pfizer Inc. No permission required to reproduce, translate, display or distribute.',
  stems: {
    period:
      "Geçen 2 hafta süresince, aşağıdaki sorunlardan ne sıklıkla rahatsız oldunuz?",
  },
  items: [
    "Kendini sinirli, kaygılı veya çok gergin hissetme",
    "Kaygılarını durduramama veya kontrol edememe",
    "Farklı şeylerden çok fazla endişelenme",
    "Gevşemede güçlük çekme",
    "Sakince oturamayacak kadar kendini huzursuz hissetme",
    "Kolayca kızma ve asabileşme",
    "Sanki çok kötü bir şey olacakmış gibi bir korku duyma",
  ],
  anchors: {
    all: {
      0: "Hiçbir zaman",
      1: "Bazı günler",
      2: "Günlerin yarıdan fazlasında",
      3: "Hemen hemen her gün",
    },
  },
};

export default wording;
