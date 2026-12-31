/**
 * The answer to a message that says plainly its writer may hurt themselves
 * (`mentionsCrisis`): a fixed text with the emergency number and the helplines
 * of `crisis-resources.ts`.
 *
 * It asks no model and waits for nothing. Every chat route runs inside
 * `withCrisisReply()`: the route itself answers and keeps both messages in the
 * thread, and when it cannot (AI switched off or without consent, no provider,
 * a spent limit, an unreadable document, a failed write), the same text goes
 * out unsaved. Only a caller the app would not let in at all is turned away.
 *
 * Nothing about it is logged, audited or passed on: that this text was shown
 * says as much about the person as the message does.
 */
import type { NextRequest } from "next/server";

import { requireAuth } from "@/lib/api-handler";
import { readBodyCapped } from "@/lib/http/read-capped";
import { localeFromLanguageTag, type Locale } from "@/lib/i18n/config";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { crisisResourcesForLocale } from "@/lib/mental-health/crisis-resources";
import { createSseStream } from "@/lib/sse/create-stream";

import { mentionsCrisis } from "./language";

/** The chat routes' own body ceiling. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * The tag that decides the country of the numbers: the one the account stores
 * or the app sends ("de-AT"), as long as it is the language of the reply. A
 * browser's `Accept-Language` is not asked, since "en-US" is its default far
 * outside the United States.
 */
function regionTag(
  request: Pick<Request, "headers">,
  locale: Locale,
  userLocale: string | null | undefined,
): string {
  const bearer = /^bearer\s/i.test(request.headers.get("authorization") ?? "");
  const sent = bearer
    ? request.headers.get("accept-language")?.split(/[,;]/)[0]?.trim()
    : null;
  return (
    [sent, userLocale].find((tag) => localeFromLanguageTag(tag) === locale) ??
    locale
  );
}

/** The reply as plain text, in the reader's language. */
export function crisisReply(args: {
  request: Pick<Request, "headers">;
  locale: Locale;
  userLocale: string | null | undefined;
}): string {
  const { t } = getServerTranslator(args.locale);
  const { emergencyNumber, resources } = crisisResourcesForLocale(
    regionTag(args.request, args.locale, args.userLocale),
  );
  return [
    t("coach.crisis.intro"),
    t("mentalHealth.crisis.ifDanger", { emergency: emergencyNumber }),
    [
      t("mentalHealth.crisis.resourcesTitle"),
      ...resources.map(
        ({ id, contacts }) =>
          `${t(`mentalHealth.crisisResource.${id}.name`)}\n${contacts.join(", ")}`,
      ),
    ].join("\n\n"),
  ].join("\n\n");
}

const answered = new WeakSet<Response>();

/** Marks the stream a route answered a crisis with. */
export function asCrisisReply(response: Response): Response {
  answered.add(response);
  return response;
}

/** The body of a crisis message, or null for every other request. */
async function crisisBody(
  request: NextRequest,
): Promise<{ conversationId?: unknown; locale?: unknown } | null> {
  try {
    const read = await readBodyCapped(request.clone(), MAX_BODY_BYTES);
    if (!read.ok) return null;
    const body = JSON.parse(read.text);
    return typeof body?.message === "string" && mentionsCrisis(body.message)
      ? body
      : null;
  } catch {
    // Not a readable body: the route says so itself.
    return null;
  }
}

/** The reply without a thread to keep it in. */
function unsavedReply(text: string, conversationId: string): Response {
  const frame = (event: object) =>
    new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
  const stream = createSseStream((controller) => {
    controller.enqueue(frame({ type: "token", token: text }));
    controller.enqueue(frame({ type: "done", conversationId, messageId: "" }));
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "private, no-store, no-transform",
    },
  });
}

/** Wraps a chat route so that a crisis message is answered whatever fails. */
export function withCrisisReply<Rest extends unknown[]>(
  route: (request: NextRequest, ...rest: Rest) => Promise<Response>,
): (request: NextRequest, ...rest: Rest) => Promise<Response> {
  return async (request, ...rest) => {
    const body = await crisisBody(request);
    if (!body) return route(request, ...rest);
    try {
      const response = await route(request, ...rest);
      if (answered.has(response)) return response;
    } catch {
      // Answered below; a caller without access is refused again there.
    }
    const { user } = await requireAuth(undefined, { writeBucket: "own" });
    const locale = await resolveServerLocale({
      request,
      override: typeof body.locale === "string" ? body.locale : null,
      userLocale: user.locale ?? null,
    });
    return unsavedReply(
      crisisReply({ request, locale, userLocale: user.locale }),
      typeof body.conversationId === "string" ? body.conversationId : "",
    );
  };
}
