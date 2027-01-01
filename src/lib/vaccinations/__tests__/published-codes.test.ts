/**
 * Every code the catalogue hands out, tied to what the issuer says it means.
 *
 * The names are copied from the WHO ATC/DDD index (J07) and the CDC CVX table
 * (`cvx.txt`), both read on 2027-01-01. A wrong code is a wrong vaccine in
 * every file, card and interface that carries it, and its shape gives nothing
 * away: tick-borne and Japanese encephalitis once stood swapped.
 *
 * Three checks: the catalogue has the code the source lists; the name the
 * source gives that code speaks of this entry's antigens and of no other; and
 * no code that names a type leaves for an entry that does not say the type.
 */
import { describe, expect, it } from "vitest";

import {
  ATC_SYSTEM,
  CVX_BY_SLUG,
  CVX_SYSTEM,
  publishedVaccineCodes,
} from "@/lib/health-cards/cvx";

import {
  ANTIGEN_SLUGS,
  VACCINE_CATALOG,
  type AntigenSlug,
} from "../vaccine-catalog";

type Published = readonly [code: string, name: string];

const PUBLISHED: Record<string, { atc: Published; cvx: Published | null }> = {
  tetanus: {
    atc: ["J07AM01", "tetanus toxoid"],
    cvx: ["112", "tetanus toxoid, unspecified formulation"],
  },
  diphtheria: { atc: ["J07AF01", "diphtheria toxoid"], cvx: null },
  pertussis: {
    atc: ["J07AJ02", "pertussis, purified antigen"],
    cvx: ["11", "pertussis"],
  },
  polio: {
    atc: ["J07BF03", "poliomyelitis, trivalent, inactivated, whole virus"],
    cvx: ["89", "polio, unspecified formulation"],
  },
  "hepatitis-b": {
    atc: ["J07BC01", "hepatitis B, purified antigen"],
    cvx: ["45", "Hep B, unspecified formulation"],
  },
  "covid-19": {
    atc: ["J07BN01", "covid-19, RNA-based vaccine"],
    cvx: ["213", "SARS-COV-2 (COVID-19) vaccine, UNSPECIFIED"],
  },
  influenza: {
    atc: ["J07BB02", "influenza, inactivated, split virus or surface antigen"],
    cvx: ["88", "influenza, unspecified formulation"],
  },
  pneumococcal: {
    atc: [
      "J07AL02",
      "pneumococcus, purified polysaccharides antigen conjugated",
    ],
    cvx: ["109", "pneumococcal, unspecified formulation"],
  },
  "herpes-zoster": {
    atc: ["J07BK03", "zoster, purified antigen"],
    cvx: ["188", "zoster, unspecified formulation"],
  },
  rsv: {
    atc: ["J07BX05", "respiratory syncytial virus vaccines"],
    cvx: ["314", "Respiratory syncytial virus (RSV) vaccine, unspecified"],
  },
  measles: {
    atc: ["J07BD01", "measles, live attenuated"],
    cvx: ["05", "measles"],
  },
  mumps: { atc: ["J07BE01", "mumps, live attenuated"], cvx: ["07", "mumps"] },
  rubella: {
    atc: ["J07BJ01", "rubella, live attenuated"],
    cvx: ["06", "rubella"],
  },
  varicella: {
    atc: ["J07BK01", "varicella, live attenuated"],
    cvx: ["21", "varicella"],
  },
  hib: {
    atc: ["J07AG01", "haemophilus influenzae B, purified antigen conjugated"],
    cvx: ["17", "Hib, unspecified formulation"],
  },
  rotavirus: {
    atc: ["J07BH01", "rota virus, live attenuated"],
    cvx: ["122", "rotavirus, unspecified formulation"],
  },
  hpv: {
    atc: [
      "J07BM03",
      "papillomavirus (human types 6, 11, 16, 18, 31, 33, 45, 52, 58)",
    ],
    cvx: ["137", "HPV, unspecified formulation"],
  },
  tuberculosis: {
    atc: ["J07AN01", "tuberculosis, live attenuated"],
    cvx: ["19", "BCG"],
  },
  fsme: {
    atc: ["J07BA01", "encephalitis, tick borne, inactivated, whole virus"],
    cvx: ["222", "Tick-borne encephalitis, unspecified"],
  },
  "hepatitis-a": {
    atc: ["J07BC02", "hepatitis A, inactivated, whole virus"],
    cvx: ["85", "Hep A, unspecified formulation"],
  },
  "meningococcal-acwy": {
    atc: [
      "J07AH08",
      "meningococcus A,C,Y,W-135, tetravalent purified polysaccharides antigen conjugated",
    ],
    cvx: ["108", "meningococcal ACWY, unspecified formulation"],
  },
  "meningococcal-b": {
    atc: ["J07AH09", "meningococcus B, multicomponent vaccine"],
    cvx: ["164", "meningococcal B, unspecified"],
  },
  rabies: {
    atc: ["J07BG01", "rabies, inactivated, whole virus"],
    cvx: ["90", "rabies, unspecified formulation"],
  },
  mpox: {
    atc: ["J07BX01", "smallpox and mpox vaccines"],
    cvx: ["325", "Vaccinia (smallpox, monkeypox), unspecified"],
  },
  typhoid: {
    atc: ["J07AP03", "typhoid, purified polysaccharide antigen"],
    cvx: ["91", "typhoid, unspecified formulation"],
  },
  "yellow-fever": {
    atc: ["J07BL01", "yellow fever, live attenuated"],
    cvx: ["184", "Yellow fever, unspecified"],
  },
  "japanese-encephalitis": {
    atc: ["J07BA02", "encephalitis, Japanese, inactivated, whole virus"],
    cvx: ["129", "Japanese Encephalitis, unspecified formulation"],
  },
  cholera: {
    atc: ["J07AE01", "cholera, inactivated, whole cell"],
    cvx: ["26", "cholera, unspecified formulation"],
  },
  dengue: {
    atc: ["J07BX04", "dengue virus vaccines"],
    cvx: ["330", "Dengue fever, unspecified"],
  },
  td: {
    atc: ["J07AM51", "tetanus toxoid, combinations with diphtheria toxoid"],
    cvx: ["139", "Td(adult) unspecified formulation"],
  },
  tdap: {
    atc: ["J07AJ52", "pertussis, purified antigen, combinations with toxoids"],
    cvx: ["115", "Tdap"],
  },
  "tdap-ipv": {
    atc: ["J07CA02", "diphtheria-pertussis-poliomyelitis-tetanus"],
    cvx: null,
  },
  "dtap-ipv": {
    atc: ["J07CA02", "diphtheria-pertussis-poliomyelitis-tetanus"],
    cvx: ["130", "DTaP-IPV"],
  },
  hexavalent: {
    atc: [
      "J07CA09",
      "diphtheria-haemophilus influenzae B-pertussis-poliomyelitis-tetanus-hepatitis B",
    ],
    cvx: ["132", "DTaP-IPV-HIB-HEP B, historical"],
  },
  mmr: {
    atc: [
      "J07BD52",
      "measles, combinations with mumps and rubella, live attenuated",
    ],
    cvx: ["03", "MMR"],
  },
  mmrv: {
    atc: [
      "J07BD54",
      "measles, combinations with mumps, rubella and varicella, live attenuated",
    ],
    cvx: ["94", "MMRV"],
  },
  "hepa-hepb": {
    atc: ["J07BC20", "combinations"],
    cvx: ["104", "Hep A-Hep B"],
  },
  "hepa-typhoid": { atc: ["J07CA10", "typhoid-hepatitis A"], cvx: null },
};

/** How the two sources speak of each antigen. */
const SPOKEN: Record<AntigenSlug, RegExp> = {
  tetanus: /tetanus|toxoids|\bTd|DTaP/i,
  diphtheria: /diphtheria|toxoids|\bTd|DTaP/i,
  pertussis: /pertussis|Tdap|DTaP/i,
  polio: /polio|IPV/i,
  measles: /measles|MMR/i,
  mumps: /mumps|MMR/i,
  rubella: /rubella|MMR/i,
  varicella: /varicella|MMRV/i,
  hib: /haemophilus influenzae B|Hib/i,
  "hepatitis-a": /hepatitis A|Hep A|^combinations$/i,
  "hepatitis-b": /hepatitis B|Hep ?B|^combinations$/i,
  influenza: /^influenza/i,
  pneumococcal: /pneumococc/i,
  "herpes-zoster": /zoster/i,
  rsv: /syncytial/i,
  "covid-19": /covid-19/i,
  fsme: /tick.borne/i,
  hpv: /papillomavirus|HPV/i,
  "meningococcal-acwy": /mening.*(A,C,Y,W-135, tetravalent|ACWY)/i,
  "meningococcal-b": /mening\w+ B\b/i,
  rotavirus: /rota ?virus/i,
  typhoid: /typhoid/i,
  rabies: /rabies/i,
  "yellow-fever": /yellow fever/i,
  "japanese-encephalitis": /japanese/i,
  cholera: /cholera/i,
  dengue: /dengue/i,
  tuberculosis: /tuberculosis|BCG/i,
  mpox: /mpox|monkeypox/i,
};

/** The whole J07 group: every vaccine code the WHO lists, by name. */
const WHO_J07: Record<string, string> = {
  J07AE01: "cholera, inactivated, whole cell",
  J07AE02: "cholera, live attenuated",
  J07AE51:
    "cholera, combinations with typhoid vaccine, inactivated, whole cell",
  J07AF01: "diphtheria toxoid",
  J07AG01: "haemophilus influenzae B, purified antigen conjugated",
  J07AG51: "haemophilus influenzae B, combinations with toxoids",
  J07AG52: "haemophilus influenzae B, combinations with pertussis and toxoids",
  J07AG53:
    "haemophilus influenzae B, combinations with meningococcus C, conjugated",
  J07AG54:
    "haemophilus influenza B, combinations with meningococcus C,Y, conjugated",
  J07AH01: "meningococcus A, purified polysaccharides antigen",
  J07AH02: "other meningococcal monovalent purified polysaccharides antigen",
  J07AH03: "meningococcus A,C, bivalent purified polysaccharides antigen",
  J07AH04:
    "meningococcus A,C,Y,W-135, tetravalent purified polysaccharides antigen",
  J07AH05: "other meningococcal polyvalent purified polysaccharides antigen",
  J07AH06: "meningococcus B, outer membrane vesicle vaccine",
  J07AH07: "meningococcus C, purified polysaccharides antigen conjugated",
  J07AH08:
    "meningococcus A,C,Y,W-135, tetravalent purified polysaccharides antigen conjugated",
  J07AH09: "meningococcus B, multicomponent vaccine",
  J07AH10: "meningococcus A, purified polysaccharides antigen conjugated",
  J07AH11:
    "meningococcus A,B,C,Y,W-135, pentavalent purified polysaccharides antigen conjugated and factor H binding protein",
  J07AH12:
    "meningococcus A, C, Y, W-135, X, pentavalent purified polysaccharides antigen conjugated",
  J07AJ01: "pertussis, inactivated, whole cell",
  J07AJ02: "pertussis, purified antigen",
  J07AJ51: "pertussis, inactivated, whole cell, combinations with toxoids",
  J07AJ52: "pertussis, purified antigen, combinations with toxoids",
  J07AL01: "pneumococcus, purified polysaccharides antigen",
  J07AL02: "pneumococcus, purified polysaccharides antigen conjugated",
  J07AL52:
    "pneumococcus purified polysaccharides antigen and haemophilus influenzae, conjugated",
  J07AM01: "tetanus toxoid",
  J07AM51: "tetanus toxoid, combinations with diphtheria toxoid",
  J07AM52: "tetanus toxoid, combinations with tetanus immunoglobulin",
  J07AN01: "tuberculosis, live attenuated",
  J07AP01: "typhoid, oral, live attenuated",
  J07AP02: "typhoid, inactivated, whole cell",
  J07AP03: "typhoid, purified polysaccharide antigen",
  J07AP10: "typhoid, combinations with paratyphi types",
  J07BA01: "encephalitis, tick borne, inactivated, whole virus",
  J07BA02: "encephalitis, Japanese, inactivated, whole virus",
  J07BA03: "encephalitis, Japanese, live attenuated",
  J07BB01: "influenza, inactivated, whole virus",
  J07BB02: "influenza, inactivated, split virus or surface antigen",
  J07BB03: "influenza, live attenuated",
  J07BB04: "influenza, virus like particles",
  J07BB05: "influenza, RNA-based vaccine",
  J07BB55: "influenza and covid-19, RNA-based vaccine",
  J07BC01: "hepatitis B, purified antigen",
  J07BC02: "hepatitis A, inactivated, whole virus",
  J07BC20: "combinations",
  J07BD01: "measles, live attenuated",
  J07BD51: "measles, combinations with mumps, live attenuated",
  J07BD52: "measles, combinations with mumps and rubella, live attenuated",
  J07BD53: "measles, combinations with rubella, live attenuated",
  J07BD54:
    "measles, combinations with mumps, rubella and varicella, live attenuated",
  J07BE01: "mumps, live attenuated",
  J07BF01: "poliomyelitis oral, monovalent, live attenuated",
  J07BF02: "poliomyelitis oral, trivalent, live attenuated",
  J07BF03: "poliomyelitis, trivalent, inactivated, whole virus",
  J07BF04: "poliomyelitis oral, bivalent, live attenuated",
  J07BG01: "rabies, inactivated, whole virus",
  J07BH01: "rota virus, live attenuated",
  J07BH02: "rota virus, pentavalent, live, reassorted",
  J07BJ01: "rubella, live attenuated",
  J07BJ51: "rubella, combinations with mumps, live attenuated",
  J07BK01: "varicella, live attenuated",
  J07BK02: "zoster, live attenuated",
  J07BK03: "zoster, purified antigen",
  J07BL01: "yellow fever, live attenuated",
  J07BM01: "papillomavirus (human types 6, 11, 16, 18)",
  J07BM02: "papillomavirus (human types 16, 18)",
  J07BM03: "papillomavirus (human types 6, 11, 16, 18, 31, 33, 45, 52, 58)",
  J07BN01: "covid-19, RNA-based vaccine",
  J07BN02: "covid-19, viral vector, non-replicating",
  J07BN03: "covid-19, inactivated virus",
  J07BN04: "covid-19, protein subunit",
  J07BN05: "covid-19, virus-like particles",
  J07BX01: "smallpox and mpox vaccines",
  J07BX02: "ebola vaccines",
  J07BX04: "dengue virus vaccines",
  J07BX05: "respiratory syncytial virus vaccines",
  J07BX06: "enterovirus 71 vaccines",
  J07CA01: "diphtheria-poliomyelitis-tetanus",
  J07CA02: "diphtheria-pertussis-poliomyelitis-tetanus",
  J07CA03: "diphtheria-rubella-tetanus",
  J07CA04: "haemophilus influenzae B and poliomyelitis",
  J07CA05: "diphtheria-hepatitis B-pertussis-tetanus",
  J07CA06:
    "diphtheria-haemophilus influenzae B-pertussis-poliomyelitis-tetanus",
  J07CA07: "diphtheria-hepatitis B-tetanus",
  J07CA08: "haemophilus influenzae B and hepatitis B",
  J07CA09:
    "diphtheria-haemophilus influenzae B-pertussis-poliomyelitis-tetanus-hepatitis B",
  J07CA10: "typhoid-hepatitis A",
  J07CA11: "diphtheria-haemophilus influenzae B-pertussis-tetanus-hepatitis B",
  J07CA12: "diphtheria-pertussis-poliomyelitis-tetanus-hepatitis B",
  J07CA13:
    "diphtheria-haemophilus influenzae B-pertussis-tetanus-hepatitis B-meningococcus A + C",
};

/** What a CDC name says when it means one type and not the disease alone. */
const TYPED_CVX =
  /live|inactivated|recombinant|mRNA|subunit|conjugate|polysaccharide|PCV|PPSV|valent|oral|whole|acellular/i;

const antigensIn = (name: string) =>
  ANTIGEN_SLUGS.filter((slug) => SPOKEN[slug].test(name));

describe("published vaccine codes", () => {
  it("lists the sources for every catalogue entry", () => {
    expect(Object.keys(PUBLISHED).sort()).toEqual(
      VACCINE_CATALOG.map((entry) => entry.slug).sort(),
    );
  });

  it.each(VACCINE_CATALOG.map((entry) => [entry.slug, entry] as const))(
    "%s carries the codes the WHO and the CDC list for it",
    (slug, entry) => {
      const { atc, cvx } = PUBLISHED[slug]!;
      expect(entry.atc).toBe(atc[0]);
      expect(CVX_BY_SLUG[slug] ?? null).toBe(cvx?.[0] ?? null);

      const antigens = ANTIGEN_SLUGS.filter((a) =>
        entry.components.includes(a),
      );
      expect(antigensIn(atc[1]), atc[1]).toEqual(antigens);
      if (cvx) expect(antigensIn(cvx[1]), cvx[1]).toEqual(antigens);
    },
  );

  it.each(VACCINE_CATALOG.map((entry) => [entry.slug, entry] as const))(
    "%s goes out under no code that names a type",
    (slug, entry) => {
      const sent = publishedVaccineCodes(entry);
      expect(sent, "a catalogue vaccine without any code").not.toEqual([]);

      const antigens = ANTIGEN_SLUGS.filter((a) =>
        entry.components.includes(a),
      );
      // Where the WHO lists several codes for the same antigens, each of them
      // is one type. Combinations with something the catalogue has no antigen
      // for are other products.
      const siblings = Object.entries(WHO_J07).filter(
        ([, name]) =>
          !/immunoglobulin|with meningococcus C/.test(name) &&
          String(antigensIn(name)) === String(antigens),
      );
      expect(siblings.map(([code]) => code)).toContain(entry.atc);
      expect(sent.some((c) => c.system === ATC_SYSTEM)).toBe(
        siblings.length === 1,
      );

      const cvx = PUBLISHED[slug]!.cvx;
      if (cvx) {
        expect(sent[0]).toEqual({ system: CVX_SYSTEM, code: cvx[0] });
        expect(cvx[1]).not.toMatch(TYPED_CVX);
      }
    },
  );
});
