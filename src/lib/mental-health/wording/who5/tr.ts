/**
 * WHO-5, Turkish: a validated translation, reproduced word for word.
 */
import type { InstrumentWording } from "../types";

const wording: InstrumentWording = {
  validated: true,
  source:
    "Psychiatric Research Unit (WHO Collaborating Centre in Mental Health, Mental Health Centre North Zealand) translation, 1998 version, Turkish validation at Celal Bayar University, Manisa, republished by WHO beside WHO/UCN/MSD/MHE/2024.1 (licence CC BY-NC-SA 3.0 IGO). Turkish version, read from https://cdn.who.int/media/docs/default-source/mental-health/five-well-being-index-(who-5)/who-5_turkish.pdf.",
  stems: { period: "Son iki hafta boyunca" },
  items: [
    "Kendimi neşeli ve keyifli hissettim",
    "Kendimi sakin ve gevşemiş hissettim",
    "Kendimi aktif ve dinç hissettim",
    "Sabahları kendimi taze ve dinlenmiş hissederek uyandım",
    "Günlük yaşantım beni ilgilendiren şeylerle dolu",
  ],
  anchors: {
    all: {
      0: "Hiçbir zaman",
      1: "Bazen",
      2: "Geçen zamanın yarısından daha azında",
      3: "Geçen zamanın yarısından çoğunda",
      4: "Çoğu zaman",
      5: "Her zaman",
    },
  },
};

export default wording;
