/**
 * SCI, Turkish: a working translation written for HealthLog (not a published
 * validated one), faithful to the eight items and their anchor sets.
 *
 * Kaynak: SCI'nin İngilizce aslından HealthLog için yapılmış çalışma çevirisi (Espie CA, Kyle SD, Hames P, et al. The Sleep Condition Indicator. BMJ Open 2014;4:e004183).
 */
import type { InstrumentWording } from "../types";

const wording: InstrumentWording = {
  validated: false,
  stems: {
    night: "Son bir ay içindeki sıradan bir geceyi düşündüğünüzde…",
    impact: "Geçen ayı düşündüğünüzde, kötü uyku ne ölçüde…",
    finally: "Son olarak…",
  },
  items: [
    "… uykuya dalmanız ne kadar sürüyor?",
    "… gece uyanırsanız toplam ne kadar süre uyanık kalıyorsunuz? (tüm uyanmaları toplayın)",
    "… haftada kaç gece uykunuzla ilgili sorun yaşıyorsunuz?",
    "… uyku kalitenizi nasıl değerlendirirsiniz?",
    "… ruh hâlinizi, enerjinizi veya ilişkilerinizi etkiledi?",
    "… dikkatinizi, verimliliğinizi veya uyanık kalmanızı etkiledi?",
    "… genel olarak sizi rahatsız etti?",
    "… ne zamandır uykunuzla ilgili sorun yaşıyorsunuz?",
  ],
  anchors: {
    duration: {
      0: "≥ 61 dk",
      1: "46–60 dk",
      2: "31–45 dk",
      3: "16–30 dk",
      4: "0–15 dk",
    },
    nights: { 0: "5–7", 1: "4", 2: "3", 3: "2", 4: "0–1" },
    quality: {
      0: "Çok kötü",
      1: "Kötü",
      2: "Orta",
      3: "İyi",
      4: "Çok iyi",
    },
    impact: {
      0: "Çok fazla",
      1: "Fazla",
      2: "Biraz",
      3: "Az",
      4: "Hiç",
    },
    problemDuration: {
      0: "> 1 yıl",
      1: "7–12 ay",
      2: "3–6 ay",
      3: "1–2 ay",
      4: "Sorunum yok / < 1 ay",
    },
  },
};

export default wording;
