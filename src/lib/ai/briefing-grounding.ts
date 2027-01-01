/**
 * v1.18.10 — Daily-Briefing number-grounding cross-check.
 *
 * The comprehensive-insight schema validates that `dailyBriefing.paragraph`,
 * `signalsOfDay[]` and `keyFindings[]` are well-shaped (non-empty strings,
 * known enums, length caps) — but it does NOT verify that any NUMBER the model
 * restates in those fields traces back to a figure the server pre-computed.
 * `recommendations[]` carry that guarantee (the citation cross-check + retry +
 * 422 in `generate-insight.ts`); the briefing block did not. A model could
 * write "your weight dropped 3 kg this week" while the snapshot's
 * `features.signalsOfDay` says 2 kg, and the payload still passed.
 *
 * This module closes that gap the same way the recommendations gate does:
 * extract every number the briefing prose asserts, and reject the payload when
 * one of them cannot be matched (within a rounding tolerance) to a figure the
 * server itself pre-computed and handed to the model. The caller turns a
 * non-empty finding list into the existing corrective-retry machinery.
 *
 * The authoritative set is derived by WALKING the prompt payload — the whole
 * aggregated-features object plus any extra section the prompt carries — not
 * by re-listing its blocks by hand. That is the same guarantee stated exactly:
 * a number is grounded iff the server gave it to the model. See
 * `authoritativeValues` for why the previous hand-maintained list had to go.
 *
 * Scope + posture:
 *  - The check only fires when `features.signalsOfDay` is present. When the
 *    server pre-computed no signals there is no authoritative number set to
 *    grade against, so the prose is left to the prompt-level grounding rule
 *    (same as before) — we never reject for a number we have nothing to
 *    compare to.
 *  - It grades NUMBERS only. Tone, framing and word choice stay the prompt's
 *    job; this is purely "did the model restate a figure we did not give it".
 *  - Pure + side-effect-free, so it unit-tests in isolation.
 */
import type { AggregatedFeatures, SignalOfDay } from "@/lib/insights/features";
import type { Locale } from "@/lib/i18n/config";
import { anyTurkishI } from "@/lib/i18n/turkish-i";
import {
  isStructuralInteger,
  refusedProseNumbers,
  sentenceAt,
  sentenceSpanAt,
  type NumKind,
  type ProseMagnitude,
} from "@/lib/ai/prose-numbers";
import { GUIDELINE_TARGET_VALUES } from "@/lib/ai/prompts/guideline-targets";

/**
 * Absolute rounding tolerance when matching a restated number to a
 * pre-computed signal figure. The model legitimately rounds ("+1.24 kg" →
 * "+1.2 kg"); anything inside this band is treated as the same number. A
 * relative slack widens it for large values (heart rate, steps) where a
 * one-decimal restatement of a server mean drifts by more than 0.15 in
 * absolute terms.
 */
const ABS_TOLERANCE = 0.15;
const REL_TOLERANCE = 0.02;

/** The briefing sub-payload we grade. Mirrors `dailyBriefingSchema` loosely. */
export interface BriefingForGrounding {
  paragraph?: unknown;
  signalsOfDay?: Array<{
    headline?: unknown;
    nudge?: unknown;
    delta?: unknown;
  }> | null;
  keyFindings?: Array<{
    headline?: unknown;
    detail?: unknown;
    delta?: unknown;
  }> | null;
}

/** One ungrounded number the briefing asserted. */
export interface UngroundedBriefingNumber {
  /** Which field carried it. */
  field: "paragraph" | "signalsOfDay" | "keyFindings";
  /** The numeric value the model wrote, as parsed. */
  value: number;
  /** The raw token the value was read from (truncated). */
  source: string;
}

/**
 * Every digit run in a free-text string as a number, `.` or `,` read as the
 * decimal point. For collecting the figures a server-written string carries
 * (a plan line, a scalar like "92%"), not for grading prose: it reads
 * "8,512" as 8.512 and splits a date or a clock time into parts. Prose is
 * graded through `refusedProseNumbers` (`prose-numbers.ts`).
 */
export function extractNumbers(
  text: string,
): Array<{ value: number; raw: string }> {
  const out: Array<{ value: number; raw: string }> = [];
  // Sign, integer part, optional decimal (.,) — bounded so we don't span words.
  const re = /[+-]?\d+(?:[.,]\d+)?/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const raw = match[0];
    const normalised = raw.replace(",", ".");
    const value = Number.parseFloat(normalised);
    if (Number.isFinite(value)) out.push({ value, raw });
  }
  return out;
}

/**
 * Depth ceiling for the payload walk. The aggregated-features object is a
 * shallow JSON tree (block → field, occasionally block → array → row), so this
 * is pure defence: a malformed or unexpectedly deep shape cannot spin the walk.
 */
const WALK_MAX_DEPTH = 8;

/**
 * Push every finite number reachable inside a JSON-shaped value. Strings are
 * NOT mined for embedded digits — only real numeric fields count as figures the
 * server computed, so a user-supplied label ("Vitamin D3 1000") can never widen
 * the allow-set.
 */
function walkNumbers(
  value: unknown,
  push: (n: number) => void,
  depth = 0,
): void {
  if (depth > WALK_MAX_DEPTH) return;
  if (typeof value === "number") {
    if (Number.isFinite(value)) push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) walkNumbers(entry, push, depth + 1);
    return;
  }
  if (value && typeof value === "object") {
    for (const entry of Object.values(value)) {
      walkNumbers(entry, push, depth + 1);
    }
  }
}

/**
 * The set of authoritative magnitudes one signal exposes. We grade against
 * absolute magnitudes so a "+1.2" delta matches a `deltaVs7` of `-1.2` only
 * when the model also flipped the sign in prose — but because briefings phrase
 * direction in words ("dropped", "up"), grading on |value| avoids penalising
 * the model for choosing a sign convention. We keep both the signed and the
 * absolute form so an exact signed restatement also matches.
 */
function authoritativeValues(
  signals: readonly SignalOfDay[],
  features?: AggregatedFeatures | null,
  extra?: unknown,
): number[] {
  const values: number[] = [];
  const push = (n: number | null | undefined) => {
    if (typeof n === "number" && Number.isFinite(n)) {
      values.push(n);
      values.push(Math.abs(n));
    }
  };
  for (const s of signals) {
    push(s.latest);
    push(s.avg7);
    push(s.avg30);
    push(s.deltaVs7);
    push(s.deltaVs30);
    push(s.spread30);
    if (s.recentAnomaly) push(s.recentAnomaly.value);
  }

  // The allow-set is now derived by WALKING the payload rather than by
  // re-listing its blocks by hand. `buildUserPrompt` serialises the WHOLE
  // aggregated-features object into the prompt, so "a number the server gave
  // the model" is precisely "a number that appears somewhere in that object" —
  // and every value in it is server-computed, so the anti-fabrication
  // guarantee is unchanged: a figure the model invented still matches nothing.
  //
  // The hand-maintained list this replaces drifted from the prompt three times
  // (v1.22 wired in the glucose / labs / preventive / workout blocks, v1.25.1
  // the clinical-depth blocks, v1.25.13 the core vitals), and each drift
  // presented as the whole briefing vanishing for users whose prose happened
  // to cite the newest block. The blocks the list still omitted — medication
  // compliance rates and streaks, the `context` counters, the correlation
  // coefficients, and every block's `coverage` object — are all fed to the
  // model and were all ungradeable, so a briefing that cited an adherence rate
  // was discarded for quoting a figure the server itself computed. Walking the
  // object removes that whole failure class instead of adding a fourth block.
  walkNumbers(features, push);
  // The comparison snapshot is handed to the model as its own prompt section
  // (`buildComparisonBlock`) with explicit current / baseline / delta figures,
  // and the system prompt asks the model to narrate them — so its numbers are
  // authoritative on exactly the same footing.
  walkNumbers(extra, push);

  // Sleep is handed over in minutes and read in hours: "7.8 hours".
  for (const minutes of sleepMinutes(features)) push(minutes / 60);

  return values;
}

function sleepMinutes(features?: AggregatedFeatures | null): number[] {
  const sleep = features?.sleep;
  return [sleep?.latest, sleep?.avg7, sleep?.avg30].filter(
    (m): m is number => typeof m === "number" && Number.isFinite(m),
  );
}

/**
 * The full hours of the sleep figures, for "over 6 hours". Small numbers, so
 * they ground only a number written with a duration unit. "7 h 47 min" is one
 * number to the tokenizer, 467 minutes, and grounds on the figure itself.
 */
function sleepFullHours(features?: AggregatedFeatures | null): number[] {
  return sleepMinutes(features).map((minutes) => Math.floor(minutes / 60));
}

/** True when `value` matches any authoritative figure within tolerance. */
function isGrounded(value: number, authoritative: readonly number[]): boolean {
  for (const a of authoritative) {
    const tol = Math.max(ABS_TOLERANCE, Math.abs(a) * REL_TOLERANCE);
    if (Math.abs(value - a) <= tol) return true;
  }
  return false;
}

/**
 * Words that name a figure as a target, a limit or a reference, in every
 * language the app ships. One bank for all of them: a fallback provider
 * answers a French reader in English.
 */
const TARGET_FRAMING = new RegExp(
  [
    // en
    String.raw`target|goal|limit(?!ed)|threshold|ceiling|cut-?off|reference|guideline|recommend|benchmark|(?<!\p{L})(?:range|window|band)(?!\p{L})`,
    // de, without "erzielt"
    String.raw`(?<!er)ziel|richtwert|grenz|schwelle|referenz|leitlinie|empfohlen|empfehl|bereich|fenster|(?<!\p{L})norm(?!\p{L})`,
    // fr
    String.raw`objectif|cible|seuil|référence|repère|recommand|plage|fourchette`,
    // es, pt-BR
    String.raw`objetivo|(?<!\p{L})(?:metas?|alvo|faixa|rango)(?!\p{L})|umbral|límite|limiar|referencia|referência|recomend|intervalo`,
    // it
    String.raw`obiettivo|soglia|riferimento|raccomand|consigliat|intervallo|(?<!\p{L})fascia`,
    // pl
    String.raw`(?<!\p{L})(?:cel(?:u|em|ów)?|pr(?:óg|og(?:u|iem|i|ów)?)|zakres\p{L}*|norm[aąęy]?)(?!\p{L})|granic|zalec|referenc`,
    // nl, without "bereikt"
    String.raw`doel|streef|(?<!\p{L})grens|drempel|limiet|referentie|richtlijn|aanbevol|bereik(?!t)`,
    // ru
    String.raw`(?<!\p{L})цел(?:ь|и|ей|ью|ев)|порог|границ|предел|(?<!\p{L})норм(?:а|ы|е|у|ой)(?!\p{L})|рекоменд|ориентир|диапазон|референс`,
    // tr
    anyTurkishI("hedef|sınır|eşi[kğ]|referans|öneri|tavsiye|kılavuz|aralı[kğ]"),
    // ko
    "목표|기준|한계|상한|권장|참고|범위|지침",
    // zh-CN
    "目标|标准|上限|阈值|推荐|建议|参考|范围|界限|指南",
  ].join("|"),
  "iu",
);

/**
 * What a sentence is about, for a number without a unit: 70 is a diastolic
 * target, never a pulse. BMI and glucose stand here so that a target of
 * another measure does not cover them; BMI targets carry no kind.
 */
const MEASURE_WORDS: ReadonlyArray<[NumKind | null, RegExp]> = [
  [
    "pulse",
    /pulse|puls(?!\p{L}{3})|heart rate|herzfrequenz|fréquence cardiaque|frecuencia cardíaca|frequência cardíaca|frequenza cardiaca|pouls|pulso|polso|tętn|hartslag|пульс|чсс|nab[ıi]?z|kalp at|맥박|심박|脉搏|心率/iu,
  ],
  [
    "pressure",
    /blood pressure|systol|diastol|blutdruck|tension|presión|pressão|pressione|ciśnieni|bloeddruk|давлени|tansiyon|kan basınc|sistolik|diyastolik|혈압|血压|收缩压|舒张压/iu,
  ],
  [
    "mass",
    /weight(?!\p{L})|gewicht|(?<!\p{L})poids|(?<!\p{L})peso(?!\p{L})|(?<!\p{L})wag[aięą](?!\p{L})|(?<!\p{L})вес(?!\p{L})|(?<!\p{L})kilo(?!gram|kalori|metre)|ağırlı[kğ]|체중|体重/iu,
  ],
  [
    "glucose",
    /glucose|blood sugar|glukos|blutzucker|glycémie|glucosa|glicemi|glukoz|bloedsuiker|глюкоз|сахар|glikoz|şeker|혈당|血糖/iu,
  ],
  [null, /(?<!\p{L})(?:bmi|imc|имт|vki)(?!\p{L})|vücut kitle|체질량|体质/iu],
];

/** "120-129/70-79": two figures over a slash are a blood pressure. */
function isPressurePair(text: string, index: number): boolean {
  return (
    /^[\d.,]+(?:\s*[-–—]\s*[\d.,]+)?\s*\/\s*\d/.test(text.slice(index)) ||
    /\d\s*\/\s*(?:[\d.,]+\s*[-–—]\s*)?$/.test(text.slice(0, index))
  );
}

/** Whether a number may be a figure of `kind`: by its unit, else its sentence. */
function mayBeOfKind(
  token: ProseMagnitude,
  kind: NumKind | null,
  text: string,
): boolean {
  if (token.kind !== null) return token.kind === kind;
  if (isPressurePair(text, token.index)) return kind === "pressure";
  const sentence = sentenceAt(text, token.index);
  const named = MEASURE_WORDS.filter(([, word]) => word.test(sentence));
  return named.length === 0 || named.some(([measure]) => measure === kind);
}

/** Whether a target word stands in front of the number or in its clause. */
function namesTarget(text: string, index: number): boolean {
  const { start, end } = sentenceSpanAt(text, index);
  const rest = text.slice(index, end);
  const clauseEnd = rest.search(/[,;:](?=\s)|[，；：、(（]|\s[-–—]\s(?!\d)/u);
  return TARGET_FRAMING.test(
    text.slice(start, clauseEnd < 0 ? end : index + clauseEnd),
  );
}

/**
 * True when the number is a guideline target the system prompt states, which
 * it asks the model to compare against ("below the 140/90 target"), as written
 * or rounded to a whole number (24.9 as 25). It must be of the target's kind,
 * by its unit or, without one, by the measure its sentence names, and that
 * sentence must name a target, limit or reference, in front of the number or
 * in its clause: "your blood pressure averaged 140/90, above target" is a
 * reading. No tolerance: around a clinical threshold a figure two percent off
 * is a different statement.
 * Trade-off: a reading invented at exactly a target passes in a clause that
 * also names the target ("averaged 140/90 and is above target"), and a target
 * named only behind a comma ("under 140/90, the usual target") is refused.
 */
function isGuidelineTarget(token: ProseMagnitude, text: string): boolean {
  return (
    !token.parts &&
    GUIDELINE_TARGET_VALUES.some(
      (target) =>
        mayBeOfKind(token, target.kind, text) &&
        (token.value === target.value ||
          token.value === Math.round(target.value)),
    ) &&
    namesTarget(text, token.index)
  );
}

/**
 * Numbers a briefing may always state without a signal match: small integers
 * the prose uses structurally (a day count, "3 signals", "last 7 days"), which
 * would otherwise false-positive against honest window/ordinal phrasing. We
 * exempt only bare integers (no decimal) that are either a small ordinal (≤ 3)
 * or one of the literal window lengths the briefing references (7/14/30/90/365).
 *
 * Trade-off: a fabricated number that happens to be exactly one of those bare
 * window integers slips through. That is the deliberate conservative choice —
 * the typical fabrication shapes (a restated delta/mean) carry a decimal or a
 * non-window magnitude (a 6.4 kg drop, a pulse of 72, "down 5 kg") and are
 * still graded; exempting the window vocabulary avoids reflexively flagging
 * every honest "over the last 7 days". A real restated health figure that is a
 * round window integer is rare and the grounding rule in the prompt remains the
 * backstop for it.
 */
const STRUCTURAL_INTEGERS = new Set([7, 14, 30, 31, 90, 365]);

/**
 * Find every number the briefing block asserts that does not trace to a
 * figure the prompt handed the model. Numbers are read by the shared prose
 * tokenizer (`prose-numbers.ts`): dates, clock times and years are not graded,
 * thousands groups are one number, a range is its two ends. Returns an empty array when the
 * briefing is absent, when no signals were pre-computed (nothing to grade
 * against), or when every restated number is grounded.
 */
export function findUngroundedBriefingNumbers(
  briefing: BriefingForGrounding | null | undefined,
  signals: readonly SignalOfDay[] | null | undefined,
  features: AggregatedFeatures | null | undefined,
  /**
   * Any further server-computed payload the prompt hands the model alongside
   * the features — today the comparison snapshot. Walked for numbers exactly
   * like `features`; pass nothing when the prompt carried no extra section.
   */
  extraPromptPayload: unknown,
  /**
   * The reader's language, which decides how a number is read ("8.512
   * Schritte" is 8512). The English reading runs as well. Required, so that no
   * caller falls back to English in silence.
   */
  locale: Locale,
): UngroundedBriefingNumber[] {
  if (!briefing) return [];
  if (!signals || signals.length === 0) return [];

  const authoritative = authoritativeValues(
    signals,
    features,
    extraPromptPayload,
  );
  // No usable authoritative figures (every field null) — nothing to grade.
  if (authoritative.length === 0) return [];
  const sleepHours = sleepFullHours(features);

  const findings: UngroundedBriefingNumber[] = [];

  const grade = (
    field: UngroundedBriefingNumber["field"],
    text: unknown,
  ): void => {
    if (typeof text !== "string" || text.length === 0) return;
    const refused = refusedProseNumbers(
      text,
      locale,
      (token) =>
        isStructuralInteger(token, STRUCTURAL_INTEGERS) ||
        isGuidelineTarget(token, text) ||
        isGrounded(token.value, authoritative) ||
        (token.kind === "duration" && sleepHours.includes(token.value)),
    );
    for (const { value, raw } of refused) {
      findings.push({ field, value, source: raw.slice(0, 32) });
    }
  };

  grade("paragraph", briefing.paragraph);
  for (const s of briefing.signalsOfDay ?? []) {
    grade("signalsOfDay", s?.headline);
    grade("signalsOfDay", s?.nudge);
    grade("signalsOfDay", s?.delta);
  }
  for (const f of briefing.keyFindings ?? []) {
    grade("keyFindings", f?.headline);
    grade("keyFindings", f?.detail);
    grade("keyFindings", f?.delta);
  }

  return findings;
}

/**
 * Read the `dailyBriefing` block off a parsed comprehensive payload, whatever
 * its concrete type (the strict `InsightResult` or the loose passthrough
 * object). Returns null when no briefing is present.
 */
export function readBriefingBlock(
  parsed: unknown,
): BriefingForGrounding | null {
  if (!parsed || typeof parsed !== "object") return null;
  const briefing = (parsed as { dailyBriefing?: unknown }).dailyBriefing;
  if (!briefing || typeof briefing !== "object") return null;
  return briefing as BriefingForGrounding;
}

/**
 * Build the corrective user-prompt suffix appended on a grounding miss, naming
 * the offending numbers so the model can self-correct on the single retry —
 * the same cite-or-omit posture the recommendations gate uses.
 */
export function buildBriefingGroundingCorrection(
  findings: readonly UngroundedBriefingNumber[],
): string {
  const list = findings
    .slice(0, 6)
    .map((f) => `${f.source} (in ${f.field})`)
    .join(", ");
  return `
Your daily-briefing block stated numbers that do NOT appear in the snapshot or in the guideline targets: ${list}.

Re-write the dailyBriefing (paragraph, signalsOfDay, keyFindings) so EVERY number you state matches a value the snapshot already gives you — the latest reading, the 7-day or 30-day average, or the signed delta against one of those — or a guideline target from the system prompt, named as the target or reference in the same sentence. Do NOT invent or re-derive a figure. If you cannot ground a number, drop the number and keep only the qualitative framing. Return the full JSON object again.
`;
}
