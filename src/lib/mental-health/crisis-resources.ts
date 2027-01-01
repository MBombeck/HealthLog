/**
 * v1.25 — locale-aware crisis-resource signposting for the PHQ-9 item-9 safety
 * path. This is SUPPORT, not interpretation: when item 9 is answered with any
 * non-zero value the UI shows a calm, non-alarmist card pointing to real help.
 *
 * The list is maintained config (not hardcoded in a component) so a self-hoster
 * can localise it. Names resolve via the `mentalHealth.crisisResource.<id>.name`
 * i18n key; the contact lines (phone numbers / URLs) are literal data, never
 * translated. The emergency number is region-specific and always shown first.
 *
 * HARD RULE: showing these resources NEVER triggers any third-party alert,
 * never notifies a contact, never emails. It is private, on-device-only
 * signposting on a self-host.
 */
import { localeRegion } from "@/lib/i18n/locale-region";

export interface CrisisResource {
  /** Stable id; the `mentalHealth.crisisResource.<id>.name` i18n key resolves the label. */
  id: string;
  /** Contact lines (phone / SMS / chat URL) — literal, not translated. */
  contacts: readonly string[];
}

export interface CrisisResourceSet {
  /** Region's universal emergency number, shown first ("if in immediate danger…"). */
  emergencyNumber: string;
  resources: readonly CrisisResource[];
}

/**
 * International fallback set (used when a region has no dedicated entry).
 * 116 123 is the harmonised European number for emotional support, in service
 * in some countries only (Germany, Poland, the United Kingdom and Ireland
 * among them), so its label says Europe.
 */
const INTERNATIONAL: CrisisResourceSet = {
  emergencyNumber: "112",
  resources: [
    { id: "findahelpline", contacts: ["findahelpline.com"] },
    { id: "euEmotionalSupport", contacts: ["116 123"] },
  ],
};

/**
 * Germany (de) — TelefonSeelsorge + youth lines + acute emergency. Nummer
 * gegen Kummer answers young people Monday to Saturday from 14:00 to 20:00
 * (nummergegenkummer.de), so its label carries the hours.
 */
const DE: CrisisResourceSet = {
  emergencyNumber: "112",
  resources: [
    {
      id: "telefonSeelsorge",
      contacts: ["0800 111 0 111", "0800 111 0 222", "telefonseelsorge.de"],
    },
    { id: "nummerGegenKummer", contacts: ["116 111"] },
    { id: "krisenchat", contacts: ["krisenchat.de"] },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Austria (at) — Telefonseelsorge Österreich + acute emergency. 144 is the
 * ambulance (gesundheit.gv.at, "Notruf"); 112 is the general European number.
 */
const AT: CrisisResourceSet = {
  emergencyNumber: "144",
  resources: [
    { id: "telefonSeelsorgeAt", contacts: ["142", "telefonseelsorge.at"] },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Switzerland (ch) — Die Dargebotene Hand + acute emergency. 143 answers
 * around the clock; the service is free, the call may be charged by the
 * phone provider (143.ch), so the label does not call it free. 144 is the
 * ambulance; 112 reaches the police (ch.ch, "Schweizer Notfallnummern").
 */
const CH: CrisisResourceSet = {
  emergencyNumber: "144",
  resources: [
    { id: "dargeboteneHand", contacts: ["143", "143.ch"] },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Combined DE/AT/CH set — used when the locale is the bare "de" code with no
 * region hint. `User.locale` in this app is a short code ("de"/"en"/…), so a
 * de-AT or de-CH self-hoster is otherwise indistinguishable from a de-DE one.
 * Serving the Germany-only freephone numbers to them left a Swiss or
 * Austrian user in crisis staring at numbers that don't connect from their
 * country. Leads with 112 (works across all three), then every country's
 * own line grouped together so nothing here is presented as DE-only.
 */
const DE_AT_CH: CrisisResourceSet = {
  emergencyNumber: "112",
  resources: [
    // Country-specific lines first, each set's own `findahelpline` entry
    // dropped so the worldwide directory appears exactly once, at the end.
    ...DE.resources.filter((r) => r.id !== "findahelpline"),
    ...AT.resources.filter((r) => r.id !== "findahelpline"),
    ...CH.resources.filter((r) => r.id !== "findahelpline"),
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/** United States (en-US region hint) — 988 + Crisis Text Line. */
const US: CrisisResourceSet = {
  emergencyNumber: "911",
  resources: [
    { id: "lifeline988", contacts: ["988"] },
    { id: "crisisTextLine", contacts: ["Text HOME to 741741"] },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Brazil, reached only by the bare region code "br". "pt-BR" and "pt_BR"
 * are not a region signal: the web folds every Portuguese reader into that
 * one bundle, so they get PT_BR_AMBIGUOUS. CVV by phone and chat, SAMU as
 * the emergency number. Both numbers are free and answer around the clock
 * (cvv.org.br; the Ministry of Health's SAMU 192 page). The chat has hours,
 * so the label says the phone is the one open all day.
 */
const BR: CrisisResourceSet = {
  emergencyNumber: "192",
  resources: [
    { id: "cvv", contacts: ["188", "cvv.org.br/chat"] },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Portugal (explicit "pt-PT" / "pt_PT" / "pt-pt"). 112 is the emergency
 * number. SNS 24 (808 24 24 24) runs the national psychological counselling
 * line around the clock as menu option 4 and transfers a call at risk to
 * INEM; SOS Voz Amiga answers daily from 15:30 to 00:30 (sosvozamiga.org).
 */
const PT: CrisisResourceSet = {
  emergencyNumber: "112",
  resources: [
    { id: "sns24", contacts: ["808 24 24 24"] },
    { id: "sosVozAmiga", contacts: ["213 544 545", "sosvozamiga.org"] },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Portuguese with no region signal. The app ships one Portuguese bundle,
 * `pt-BR`, and `localeFromLanguageTag` folds `pt-PT`, `pt-AO` and bare `pt`
 * into it, so a stored "pt-BR" says only that the reader reads Portuguese:
 * it is as likely to be someone in Lisbon as in São Paulo. The account keeps
 * no country to tell them apart. Following DE_AT_CH, the set leads with 112
 * (the emergency number across Portugal and the EU, which mobile networks in
 * Brazil also route to the police) and the worldwide directory, then names
 * every country's own lines with the country in the label, so nothing reads
 * as if it reached everyone.
 */
const PT_BR_AMBIGUOUS: CrisisResourceSet = {
  emergencyNumber: "112",
  resources: [
    { id: "findahelpline", contacts: ["findahelpline.com"] },
    ...BR.resources.filter((r) => r.id !== "findahelpline"),
    { id: "samu", contacts: ["192"] },
    ...PT.resources.filter((r) => r.id !== "findahelpline"),
  ],
};

/**
 * The Netherlands (explicit "nl-NL" / "nl_NL"). 112 is the emergency number.
 * 113 Zelfmoordpreventie answers by phone on 113 or the free 0800-0113 and by
 * chat on 113.nl, anonymously.
 */
const NL: CrisisResourceSet = {
  emergencyNumber: "112",
  resources: [
    {
      id: "zelfmoordpreventie113",
      contacts: ["113", "0800-0113", "113.nl"],
    },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Belgium (explicit "nl-BE" / "nl_BE", or the bare region "be"). 112 is the
 * emergency number. The Zelfmoordlijn answers 1813 around the clock and runs
 * a chat in the evenings (zelfmoord1813.be).
 */
const BE: CrisisResourceSet = {
  emergencyNumber: "112",
  resources: [
    { id: "zelfmoordlijn1813", contacts: ["1813", "zelfmoord1813.be"] },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * South Korea (the region "kr", and Korean with no region, which is read
 * almost only there). 119 is the emergency number for an ambulance. Since
 * January 2024 the national suicide prevention line 109 has taken over the
 * earlier counselling numbers and answers around the clock.
 */
const KR: CrisisResourceSet = {
  emergencyNumber: "119",
  resources: [
    { id: "suicidePrevention109", contacts: ["109"] },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Mainland China, reached only by a region tag that names it ("zh-Hans-CN",
 * "en-CN"). The bare "zh-CN" is not one: the web stores it for its one
 * Chinese bundle, which readers in Singapore share (see
 * crisisResourcesForLocale). 120 is the national number for pre-hospital
 * medical emergencies; police is 110 and fire 119. 112 is not a dependable
 * emergency number there. Source: National Health Commission, emergency
 * numbers in the Chinese mainland (en.nhc.gov.cn/2019-03/05/c_74520.htm).
 * 12356 is the national psychological assistance hotline the National Health
 * Commission set up, connected in every province since 1 May 2025, for
 * counselling and crisis intervention. It is a mainland number, so it follows
 * the same region-only rule as 120. The commission requires at least 18
 * hours of service a day; the hours beyond that are set locally (Xinhua,
 * news.cn/20250508/41e0836a641449099f4a218a84122d94/c.html; Guangming Daily,
 * m.gmw.cn/2024-12/25/content_1303931839.htm).
 */
const CN: CrisisResourceSet = {
  emergencyNumber: "120",
  resources: [
    { id: "psychologicalAssistance12356", contacts: ["12356"] },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Taiwan (the region "tw"). 119 reaches both the ambulance and the fire
 * service; police is 110. Source: Taipei City Government, emergency
 * telephone numbers (english.gov.taipei), and the Taipei City Fire
 * Department (english.119.gov.taipei).
 */
const TW: CrisisResourceSet = {
  emergencyNumber: "119",
  resources: [{ id: "findahelpline", contacts: ["findahelpline.com"] }],
};

/**
 * Hong Kong (the region "hk"). 999 reaches police, fire and ambulance.
 * Source: GovHK, getting emergency help
 * (gov.hk/en/nonresidents/visitinghk/usefulinfo/emergency.htm).
 */
const HK: CrisisResourceSet = {
  emergencyNumber: "999",
  resources: [{ id: "findahelpline", contacts: ["findahelpline.com"] }],
};

/**
 * Macao (the region "mo"). 999 is the emergency hotline of the Public
 * Security Police Force, also for an ambulance. Source: Macao SAR
 * Government portal (gov.mo/en/?p=36370).
 */
const MO: CrisisResourceSet = {
  emergencyNumber: "999",
  resources: [{ id: "findahelpline", contacts: ["findahelpline.com"] }],
};

/**
 * France (the region "fr", and French with no region). 112 is the emergency
 * number. 3114, the national suicide prevention number, answers around the
 * clock and free of charge across France; nurses and psychologists trained
 * in suicide prevention pick up (3114.fr; sante.fr, "Le numéro national de
 * prévention du suicide"). A French reader outside France sees the label
 * name the country and still has 112 and the worldwide directory.
 */
const FR: CrisisResourceSet = {
  emergencyNumber: "112",
  resources: [
    { id: "numero3114", contacts: ["3114", "3114.fr"] },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Italy (the region "it", and Italian with no region). 112 is the emergency
 * number. Telefono Amico Italia answers its national number every day around
 * the clock (telefonoamico.it, "tutti i giorni 24 ore su 24"; ANSA reported
 * the move from 9:00 to midnight to 24 hours in September 2026). It is an
 * ordinary Milan number, so the call is charged as one. Italian readers in
 * Switzerland reach Die Dargebotene Hand through the region "ch".
 */
const IT: CrisisResourceSet = {
  emergencyNumber: "112",
  resources: [
    { id: "telefonoAmico", contacts: ["02 2327 2327", "telefonoamico.it"] },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Poland (the region "pl", and Polish with no region). 112 is the emergency
 * number. 116 123 is the line for adults in emotional crisis, run by
 * Niebieska Linia of the Instytut Psychologii Zdrowia PTP; 116 111 is the
 * line for children and young people, run by Fundacja Dajemy Dzieciom Siłę.
 * Both are free, anonymous and answer around the clock (Ministry of Digital
 * Affairs, gov.pl/web/cyfryzacja, 27 October 2025; niebieskalinia.pl).
 */
const PL: CrisisResourceSet = {
  emergencyNumber: "112",
  resources: [
    { id: "telefonZaufania116123", contacts: ["116 123"] },
    { id: "telefonZaufania116111", contacts: ["116 111", "116111.pl"] },
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Türkiye (the region "tr", and Turkish with no region). 112 is the one
 * emergency number, for ambulance and police alike (Ministry of the Interior,
 * 112.gov.tr/hakkimizda); it also answers across the EU, where many Turkish
 * readers live. No national line for suicide prevention is listed because no
 * official source names one: the 183 line of the Ministry of Family and
 * Social Services (alo183.aile.gov.tr) gives advice on social services and
 * takes reports of violence, and is not described as a crisis line.
 */
const TR: CrisisResourceSet = {
  emergencyNumber: "112",
  resources: [{ id: "findahelpline", contacts: ["findahelpline.com"] }],
};

/**
 * Dutch with no region signal. The app ships one Dutch bundle, `nl`, read in
 * the Netherlands and in Flanders alike, and the account keeps no country to
 * tell them apart. Following DE_AT_CH, the set leads with 112 (the emergency
 * number in both countries) and names each country's line with the country
 * in its label, so nothing reads as if it reached everyone.
 */
const NL_BE: CrisisResourceSet = {
  emergencyNumber: "112",
  resources: [
    ...NL.resources.filter((r) => r.id !== "findahelpline"),
    ...BE.resources.filter((r) => r.id !== "findahelpline"),
    { id: "findahelpline", contacts: ["findahelpline.com"] },
  ],
};

/**
 * Country sets reached by a region subtag, whatever the language. Someone in
 * Belgium with the phone in English sends "en-BE" and gets Belgium's line,
 * not the international set.
 */
const BY_REGION: Readonly<Record<string, CrisisResourceSet>> = {
  at: AT,
  be: BE,
  br: BR,
  ch: CH,
  cn: CN,
  de: DE,
  fr: FR,
  hk: HK,
  it: IT,
  kr: KR,
  mo: MO,
  nl: NL,
  pl: PL,
  pt: PT,
  tr: TR,
  tw: TW,
  us: US,
};

/**
 * Countries without a set of their own whose emergency number is certain: the
 * one that brings an ambulance. Norway's is 113 (helsenorge.no) and
 * Liechtenstein's 144 (landespolizei.li), where 112 is the police. In the
 * United Kingdom (gov.uk), Iceland (112.is) and Turkey (gov.uk travel advice)
 * 112 reaches all services.
 */
const NUMBER_BY_REGION: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    "bg cy cz dk ee es fi gb gr hr hu ie is lt lu lv mt ro se si sk tr"
      .split(" ")
      .map((region) => [region, "112"]),
  ),
  ca: "911",
  li: "144",
  mx: "911",
  no: "113",
};

/** Every emergency number above. */
export const EMERGENCY_NUMBERS: ReadonlySet<string> = new Set([
  ...[INTERNATIONAL, ...Object.values(BY_REGION)].map((s) => s.emergencyNumber),
  ...Object.values(NUMBER_BY_REGION),
]);

/**
 * Resolve a crisis-resource set from the user's locale. The region subtag
 * decides first: any language with a region we have a set for ("en-BE",
 * "fr-CH", "en-AT", "de-DE") gets that country's set. Without a region the
 * language decides, coarsely, and anything unknown gets the international
 * set: the goal is to always surface SOMETHING actionable, never to be
 * exhaustive.
 *
 * One tag is not a region signal: "pt-BR" is the web's folded Portuguese
 * bundle (see PT_BR_AMBIGUOUS), so it keeps the ambiguous set. The web stores
 * the app locale, which is otherwise a bare "de", "nl", "en", so it lands on
 * the combined sets: never assume Germany, the Netherlands or Brazil when the
 * region is unknown. "zh-CN" is the same case: the web folds "zh", "zh-Hans"
 * and "zh-SG" into that one bundle, so it keeps the international set (112
 * and the worldwide directory) rather than mainland China's 120, which is no
 * emergency number in Singapore. China, Taiwan, Hong Kong and Macao are
 * reached only through a region subtag the client actually sent. A bare country code ("at", "ch", "us", "br", "be", "kr")
 * still resolves to that country.
 */
export function crisisResourcesForLocale(
  locale: string | null | undefined,
): CrisisResourceSet {
  const lc = (locale ?? "").trim().toLowerCase().replaceAll("_", "-");
  if (lc === "pt-br") return PT_BR_AMBIGUOUS;
  if (lc === "zh-cn") return INTERNATIONAL;
  const region = localeRegion(lc)?.toLowerCase() ?? null;
  if (region !== null) {
    const byRegion = BY_REGION[region];
    if (byRegion) return byRegion;
    // The language's helplines, with the number of the country.
    const emergencyNumber = NUMBER_BY_REGION[region];
    if (emergencyNumber) {
      return {
        ...crisisResourcesForLocale(`${lc.split("-")[0]}-zz`),
        emergencyNumber,
      };
    }
  }
  if (
    lc === "at" ||
    lc === "ch" ||
    lc === "us" ||
    lc === "br" ||
    lc === "be" ||
    lc === "kr"
  ) {
    return BY_REGION[lc];
  }
  const language = lc.split("-")[0];
  if (language === "de") return DE_AT_CH;
  // Any other Portuguese tag (pt, pt-AO, pt-MZ) still gets 112 and the
  // worldwide directory first.
  if (language === "pt") return PT_BR_AMBIGUOUS;
  // The bare "nl" the web stores, and any other Dutch tag: both countries.
  if (language === "nl") return NL_BE;
  if (language === "ko") return KR;
  // French, Italian and Polish with no region known to the table: the
  // country where the language is mostly read, its line named with the
  // country, 112 first.
  if (language === "fr") return FR;
  if (language === "it") return IT;
  if (language === "pl") return PL;
  if (language === "tr") return TR;
  return INTERNATIONAL;
}

/** The region a tag names. The web's "pt-BR" and "zh-CN" name a language. */
export function regionOf(tag: string): string | null {
  const lc = tag.trim().toLowerCase().replaceAll("_", "-");
  if (lc === "pt-br" || lc === "zh-cn") return null;
  return localeRegion(lc)?.toLowerCase() ?? null;
}

/** Bare language tags that settle the country, or countries of one number. */
const SETTLED = new Set(["de", "fr", "it", "ko", "nl", "pl", "tr"]);

/**
 * The emergency number the tag names for certain, or null. A set above always
 * has a number, since a card must show one; an English or Spanish reader with
 * no country gets 112 there, which is wrong in the United States.
 */
export function knownEmergencyNumber(tag: string): string | null {
  const lc = tag.trim().toLowerCase().replaceAll("_", "-");
  const region = regionOf(lc);
  if (region) {
    return (
      BY_REGION[region]?.emergencyNumber ?? NUMBER_BY_REGION[region] ?? null
    );
  }
  return SETTLED.has(lc) ? crisisResourcesForLocale(lc).emergencyNumber : null;
}
