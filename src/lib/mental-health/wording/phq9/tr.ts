/**
 * PHQ-9, Turkish: a validated translation, reproduced word for word.
 *
 * One missing space is set: item 8 prints "tam aksine— normalden".
 */
import type { InstrumentWording } from "../types";

const wording: InstrumentWording = {
  validated: true,
  source:
    'Pfizer Inc., PHQ-9, official translation "Turkish for Turkey", read from https://www.phqscreeners.com/images/sites/g/files/g10060481/f/201412/PHQ9_Turkish%20for%20Turkey.pdf. Developed by Drs. Robert L. Spitzer, Janet B.W. Williams, Kurt Kroenke and colleagues, with an educational grant from Pfizer Inc. No permission required to reproduce, translate, display or distribute.',
  stems: {
    period:
      "Son 2 hafta içerisinde, aşağıdaki sorunlardan herhangi biri sizi ne sıklıkla rahatsız etti?",
  },
  items: [
    "Bir şeyleri yapmaya az ilgi veya zevk duymak",
    "Üzgün, depresif veya umutsuz hissetmek",
    "Uykuya dalmada veya uyumaya devam etmekte zorluk, veya çok fazla uyumak",
    "Yorgun hissetmek veya enerjinizin az olması",
    "İştahsızlık veya çok fazla yemek",
    "Kendinizi kötü hissetmeniz — veya kendinizi başarısız ya da kendinizi veya ailenizi hayal kırıklığına uğrattığınızı düşünmeniz",
    "Gazete okumak veya televizyon seyretmek gibi faaliyetlerde dikkatinizi toplamakta güçlük çekmeniz",
    "Başkalarının fark edebileceği kadar yavaş hareket etmeniz veya konuşmanız? Veya tam aksine — normalden çok daha fazla hareket edecek kadar kıpır kıpır veya huzursuz olmanız",
    "Ölmüş olsanız daha iyi olacağınız veya bir şekilde kendinize zarar verme düşünceleri",
  ],
  anchors: {
    all: {
      0: "Hiçbir zaman",
      1: "Bazı günler",
      2: "Günlerin yarıdan fazlasında",
      3: "Hemen hemen her gün",
    },
  },
  functional: {
    title:
      "Bu sorunlardan herhangi birini işaretlediyseniz, bu sorunlar işinizi yapmanızda, evinizle ilgili işleri halletmenizde veya diğer insanlarla olan ilişkilerinizde ne kadar zorluk yarattı?",
    anchors: {
      0: "Hiç zorluk yaratmadı",
      1: "Oldukça zorluk yarattı",
      2: "Çok zorluk yarattı",
      3: "Aşırı derecede zorluk yarattı",
    },
  },
};

export default wording;
