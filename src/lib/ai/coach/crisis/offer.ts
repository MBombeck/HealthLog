/**
 * The paragraph with the helplines under a model's answer to somebody who
 * sounds in distress: when it was last shown in the thread, keeping it with
 * the answer, and leaving it out of what a model reads later.
 *
 * It is part of the message text like any other sentence, so every client
 * shows it and nothing beside the encrypted text says that it is there.
 */
import { decryptFromBytes, encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { prisma } from "@/lib/db";
import { locales } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";

/** The paragraph is not repeated in a thread before this has passed. */
const OFFER_AGAIN_MS = 24 * 60 * 60 * 1000;

/** Assistant messages no model wrote. */
const NOT_FROM_A_MODEL = ["refusal", "reuse", "decision", "cancelled"];

/** A sentence in every language a thread may hold it in. */
const inEveryLanguage = (key: string) =>
  locales.map((locale) => getServerTranslator(locale).t(key));

/**
 * Earlier wordings that stored threads still hold. When a sentence changes,
 * the old one goes here: otherwise a model reads the numbers in old answers,
 * and the thread gets the paragraph again within the day.
 */
const EARLIER_OFFER_LINES = [
  "Şu anda zor bir dönemden geçiyorsanız buradan birine ulaşabilirsiniz:",
];
const EARLIER_CRISIS_OPENINGS = [
  "Yazdıklarınız, kendinize zarar verebileceğinizi ya da artık yaşamak istemediğinizi düşündürüyor.",
];

const OFFER_LINES = [
  ...inEveryLanguage("coach.crisis.offer"),
  ...EARLIER_OFFER_LINES,
];
const CRISIS_OPENINGS = [
  ...inEveryLanguage("coach.crisis.heard"),
  ...EARLIER_CRISIS_OPENINGS,
];

/** The paragraph under an answer, and whether the thread holds it too. */
export interface Offer {
  text: string;
  kept: boolean;
}

/**
 * What `done` says about a fixed text, for an app that screens or stores
 * answers: where in the streamed text it begins, and that the thread does
 * not hold it.
 */
export interface FixedText {
  fixedFrom: number;
  fixedUnsaved?: true;
}

/** That, for the paragraph under an answer of `spoken` characters. */
export const fixedUnder = (spoken: number, offer: Offer): FixedText => ({
  fixedFrom: spoken + underAnswer("").length,
  ...(offer.kept ? {} : { fixedUnsaved: true }),
});

/** The answer with the paragraph under it, as it is streamed and stored. */
export const underAnswer = (offer: string) => `\n\n${offer}`;

/** The text without the paragraph under it. */
function withoutOffer(content: string): string {
  for (const line of OFFER_LINES) {
    const at = content.lastIndexOf(underAnswer(`${line}\n\n`));
    if (at >= 0) return content.slice(0, at);
  }
  return content;
}

/** A stored message as a model may read it: an answer as it was written. */
export function forModel(message: { role: string; content: string }): string {
  return message.role === "assistant"
    ? withoutOffer(message.content)
    : message.content;
}

/** Whether a stored message shows the numbers: the paragraph or a crisis reply. */
function showsNumbers(content: string): boolean {
  return (
    withoutOffer(content) !== content ||
    CRISIS_OPENINGS.some((opening) => content.startsWith(opening))
  );
}

function read(bytes: Uint8Array): string | null {
  try {
    return decryptFromBytes(bytes);
  } catch {
    return null;
  }
}

/**
 * Whether the answer `messageId` gets the paragraph `offer`, which is then
 * already kept with it. Not under an answer no model gave, and not when the
 * thread showed the numbers within `OFFER_AGAIN_MS`, unless this very answer
 * lost the emergency number (`always`).
 *
 * In a managed profile (`keep: false`) it is shown and not kept: the
 * profile's threads are read by others, and it would tell them.
 */
export async function takesOffer(args: {
  userId: string;
  messageId: string;
  offer: string;
  keep: boolean;
  always?: boolean;
}): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const answer = await tx.coachMessage.findFirst({
      where: {
        id: args.messageId,
        role: "assistant",
        conversation: { userId: args.userId },
      },
      select: {
        conversationId: true,
        providerType: true,
        encryptedContent: true,
      },
    });
    if (!answer || NOT_FROM_A_MODEL.includes(answer.providerType ?? "")) {
      return false;
    }
    if (!args.keep) return true;

    // One at a time per thread: of two answers that end together, the second
    // sees the paragraph under the first.
    await tx.$queryRaw`SELECT id FROM coach_conversations WHERE id = ${answer.conversationId} FOR UPDATE`;
    const recent = await tx.coachMessage.findMany({
      where: {
        conversationId: answer.conversationId,
        role: "assistant",
        createdAt: { gt: new Date(Date.now() - OFFER_AGAIN_MS) },
      },
      select: { encryptedContent: true },
    });
    if (
      !args.always &&
      recent.some((m) => showsNumbers(read(m.encryptedContent) ?? ""))
    ) {
      return false;
    }
    const content =
      decryptFromBytes(answer.encryptedContent) + underAnswer(args.offer);
    await tx.coachMessage.update({
      where: { id: args.messageId },
      data: { encryptedContent: encryptToBytes(content) },
    });
    return true;
  });
}
