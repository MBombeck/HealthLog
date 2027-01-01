/**
 * The fixed answers with the emergency number and the helplines of
 * `crisis-resources.ts`. They ask no model.
 *
 *   - A message that says plainly its writer may hurt themselves
 *     (`mentionsCrisis`) always gets one. The route answers and keeps both
 *     messages in the thread; when it cannot (AI switched off or without
 *     consent, no provider, a spent limit, an unreadable document, a failed
 *     write), or when a guardian writes in a managed profile, the same text
 *     goes out unsaved.
 *   - A message that only sounds near it (`soundsDistressed`) is the model's
 *     to answer. The helplines stand under its answer, once a day in a
 *     thread (`offer.ts`). When no model can answer, not even to the end of
 *     its reply, they stand under the usual sentence for that failure,
 *     unsaved.
 *
 * Every chat route runs inside `withCrisisReply()`. Only a caller the
 * app does not let in is turned away.
 *
 * None of it is logged, audited or passed on: that it was shown says as
 * much about the person as the message does.
 */
import type { NextRequest } from "next/server";

import type { EmergencyHelp } from "@/lib/ai/coach/emergency-number";
import { coachErrorSentence } from "@/lib/ai/coach/error-sentence";
import { AiUnavailableError } from "@/lib/ai/capabilities/refusal";
import { ConsentRequiredError } from "@/lib/ai/consent-guard";
import { HttpError, requireAuth } from "@/lib/api-handler";
import { readBodyCapped } from "@/lib/http/read-capped";
import type { Locale } from "@/lib/i18n/config";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { getEvent } from "@/lib/logging/context";
import { fireAndForget } from "@/lib/logging/fire-and-forget";
import {
  crisisResourcesForLocale,
  knownEmergencyNumber,
  regionOf,
} from "@/lib/mental-health/crisis-resources";
import { registryOfZone } from "@/lib/medications/medicine-registry-default";
import { createSseStream, type SseController } from "@/lib/sse/create-stream";

import { mentionsCrisis, soundsDistressed } from "./language";
import {
  fixedUnder,
  takesOffer,
  underAnswer,
  type FixedText,
  type Offer,
} from "./offer";

/** The chat routes' own body ceiling. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * The tag that decides the country of the numbers: the one an app sends or
 * the account stores, as long as it is the language of the reply. It names a
 * country only when it carries a region ("de-AT", "zh-Hans-CN"); a bare "en"
 * gets the numbers `crisis-resources.ts` holds for the language. A browser's
 * `Accept-Language` is not asked, since "en-US" is its default far outside
 * the United States.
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
  const language = (tag: string) => tag.toLowerCase().split(/[-_]/)[0];
  return (
    [sent, userLocale].find(
      (tag) => tag && language(tag) === language(locale),
    ) ?? locale
  );
}

/** The account whose thread it is, and the one who writes in it. */
interface Writer {
  user: { id: string };
  actor: { id: string; locale?: string | null; timezone?: string | null };
}

interface Reader {
  request: Pick<Request, "headers">;
  locale: Locale;
  userLocale: string | null | undefined;
  timezone?: string | null;
}

/**
 * The tag for the numbers, and the emergency number when the country is
 * known. A region the account or the app names always wins, on a journey too.
 * Without one the account's time zone names it, where the language leaves the
 * number open or names another; a zone in Germany says nothing, every account
 * starts with one.
 */
function countryOf({ request, locale, userLocale, timezone }: Reader): {
  tag: string;
  number: string | null;
} {
  const tag = regionTag(request, locale, userLocale);
  const number = knownEmergencyNumber(tag);
  const zone = regionOf(tag) ? null : registryOfZone(timezone);
  if (!zone || zone === "DE") return { tag, number };
  // "und" is no language: "pt-BR" alone means the web's Portuguese bundle.
  const zoned = `und-${zone}`;
  const there = knownEmergencyNumber(zoned);
  return there && there !== number
    ? { tag: zoned, number: there }
    : { tag, number };
}

/** The emergency line and one entry per helpline, for the reader's country. */
function numbers(reader: Reader): { danger: string; people: string[] } {
  const { t } = getServerTranslator(reader.locale);
  const { tag, number } = countryOf(reader);
  const { emergencyNumber, resources } = crisisResourcesForLocale(tag);
  return {
    danger: t("mentalHealth.crisis.ifDanger", {
      emergency: number ?? emergencyNumber,
    }),
    people: resources.map(
      ({ id, contacts }) =>
        `${t(`mentalHealth.crisisResource.${id}.name`)}\n${contacts.join(", ")}`,
    ),
  };
}

/** "Please talk to someone", the emergency number and the helplines. */
function helplines(reader: Reader): string[] {
  const { t } = getServerTranslator(reader.locale);
  const { danger, people } = numbers(reader);
  return [
    t("coach.crisis.talk"),
    danger,
    t("mentalHealth.crisis.resourcesTitle"),
    ...people,
  ];
}

/** The paragraph under a model's answer: an offer that claims nothing. */
export function crisisOffer(reader: Reader): string {
  const { t } = getServerTranslator(reader.locale);
  const { danger, people } = numbers(reader);
  return [t("coach.crisis.offer"), ...people, danger].join("\n\n");
}

/** The answer to a plain crisis, as plain text in the reader's language. */
export function crisisReply(reader: Reader): string {
  const { t } = getServerTranslator(reader.locale);
  return [t("coach.crisis.heard"), ...helplines(reader)].join("\n\n");
}

/**
 * Puts the paragraph under the answer `messageId`, or says that it gets none.
 * In a managed profile it is shown and not kept.
 */
async function offerUnder(
  reader: Reader,
  auth: Writer,
  messageId: string,
  always = false,
): Promise<Offer | null> {
  const text = crisisOffer(reader);
  const keep = auth.actor.id === auth.user.id;
  try {
    const takes = await takesOffer({
      userId: auth.user.id,
      messageId,
      offer: text,
      keep,
      always,
    });
    return takes ? { text, kept: keep } : null;
  } catch {
    // A failed read or write must not cost the person the numbers.
    return { text, kept: false };
  }
}

/** The emergency number for a chat turn, for whoever writes. */
export function emergencyHelp(
  request: Pick<Request, "headers">,
  locale: Locale,
  auth: Writer,
): EmergencyHelp {
  const { locale: userLocale, timezone } = auth.actor;
  const reader = { request, locale, userLocale, timezone };
  const { number } = countryOf(reader);
  const { t } = getServerTranslator(locale);
  const inWords = t("coach.crisis.localNumber");
  return {
    number,
    inWords,
    line: t("mentalHealth.crisis.ifDanger", { emergency: number ?? inWords }),
    offerUnder: (messageId) => offerUnder(reader, auth, messageId, true),
  };
}

const answered = new WeakSet<Response>();

/** Marks the stream a route answered a crisis with. */
export function asCrisisReply(response: Response): Response {
  answered.add(response);
  return response;
}

interface ChatBody {
  message: string;
  locale?: unknown;
}

/** The body of a message in crisis or distress, or null for every other. */
async function distressBody(request: NextRequest): Promise<ChatBody | null> {
  try {
    const read = await readBodyCapped(request.clone(), MAX_BODY_BYTES);
    if (!read.ok) return null;
    const body = JSON.parse(read.text);
    return typeof body?.message === "string" && soundsDistressed(body.message)
      ? body
      : null;
  } catch {
    // Not a readable body: the route says so itself.
    return null;
  }
}

const encode = (text: string) => new TextEncoder().encode(text);
const eventFrame = (event: object) =>
  encode(`data: ${JSON.stringify(event)}\n\n`);
const tokenFrame = (token: string) => eventFrame({ type: "token", token });

/** The frames of a chat stream, with the event of each that carries one. */
async function* framesOf(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const frames = (rest + decoder.decode(value, { stream: true })).split(
      "\n\n",
    );
    rest = frames.pop() ?? "";
    for (const frame of frames) {
      yield {
        bytes: encode(`${frame}\n\n`),
        event: frame.startsWith("data: ")
          ? JSON.parse(frame.slice("data: ".length))
          : null,
      };
    }
  }
}

/** The route's own crisis reply, which is a fixed text from start to end. */
function markFixed(response: Response): Response {
  const reader = response.body!.getReader();
  const stream = createSseStream(async (controller) => {
    for await (const { bytes, event } of framesOf(reader)) {
      controller.enqueue(
        event?.type === "done" ? eventFrame({ ...event, fixedFrom: 0 }) : bytes,
      );
    }
  });
  return new Response(stream, { status: 200, headers: response.headers });
}

/**
 * Sends `text` as an answer that is kept in no thread. `done` names none: a
 * client would hold on to an empty or foreign id and send it back.
 */
function sendUnsaved(controller: SseController, text: string, spoken = 0) {
  const gap = spoken > 0 ? "\n\n" : "";
  const fixed: FixedText = {
    fixedFrom: spoken + gap.length,
    fixedUnsaved: true,
  };
  controller.enqueue(tokenFrame(gap + text));
  controller.enqueue(eventFrame({ type: "done", ...fixed }));
}

function unsavedReply(text: string): Response {
  return new Response(
    createSseStream((controller) => sendUnsaved(controller, text)),
    {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "private, no-store, no-transform",
      },
    },
  );
}

/** The error code of a stream that broke off without naming one. */
const BROKEN_OFF = "coach.stream";

/**
 * The code of a refusal that means "no model can answer", or null for one
 * that is about the request itself (a bad body, a missing conversation).
 */
async function refusalCode(response: Response): Promise<string | null> {
  const { status } = response;
  const { meta } = await response
    .clone()
    .json()
    .catch(() => ({}));
  const about = status === 403 || status === 429 || status >= 500;
  return about || meta?.capability ? (meta?.errorCode ?? BROKEN_OFF) : null;
}

function thrownCode(error: unknown): string | null {
  if (error instanceof AiUnavailableError) return error.meta.errorCode;
  if (error instanceof ConsentRequiredError) return error.errorCode;
  if (error instanceof HttpError && error.statusCode < 500) return null;
  getEvent()?.setError(
    error instanceof Error ? error : new Error("Unknown chat route error"),
  );
  return BROKEN_OFF;
}

/**
 * The route's stream, passed on frame by frame. An `error` frame, or an end
 * without `done`, is replaced by the fixed text. A finished answer gets what
 * `offerFor` returns for it: what follows the text (`provenance` and the
 * rest) waits for `done`, which names the message, so that the paragraph
 * reaches the client as the end of the text.
 */
function guardStream(
  response: Response,
  text: (code: string) => string,
  offerFor: (messageId: string) => Promise<Offer | null>,
): Response {
  const reader = response.body!.getReader();
  const stream = createSseStream(async (controller) => {
    controller.signal.addEventListener("abort", () => {
      fireAndForget(() => reader.cancel(), { action: "coach.stream.cancel" });
    });
    let spoken = 0;
    let held = false;
    let code = BROKEN_OFF;
    const waiting: Uint8Array[] = [];
    const passOn = () => {
      for (const frame of waiting.splice(0)) controller.enqueue(frame);
    };
    try {
      for await (const { bytes, event } of framesOf(reader)) {
        if (event?.type === "error") {
          code = event.code;
          break;
        }
        if (event?.type === "done") {
          // An answer that lost the emergency number has the paragraph.
          const has = event.fixedFrom !== undefined;
          const offer =
            !has && spoken > 0 && event.messageId && !controller.signal.aborted
              ? await offerFor(event.messageId)
              : null;
          if (offer) controller.enqueue(tokenFrame(underAnswer(offer.text)));
          passOn();
          controller.enqueue(
            offer
              ? eventFrame({ ...event, ...fixedUnder(spoken, offer) })
              : bytes,
          );
          return;
        }
        if (event?.type === "provenance") held = true;
        waiting.push(bytes);
        if (!held) passOn();
        if (event?.type === "token") spoken += event.token.length;
      }
    } catch {
      // The stream broke: the same as an end without `done`.
    }
    passOn();
    sendUnsaved(controller, text(code), spoken);
  });
  return new Response(stream, {
    status: 200,
    headers: response.headers,
  });
}

/** Wraps a chat route so that a person in distress is answered in any case. */
export function withCrisisReply<Rest extends unknown[]>(
  route: (request: NextRequest, ...rest: Rest) => Promise<Response>,
): (request: NextRequest, ...rest: Rest) => Promise<Response> {
  return async (request, ...rest) => {
    const body = await distressBody(request);
    if (!body) return route(request, ...rest);
    const plain = mentionsCrisis(body.message);

    // A caller the app does not let in is refused here as everywhere. The
    // one who writes is the guardian when a managed profile is open.
    const { user, actor } = await requireAuth(undefined, {
      writeBucket: "own",
    });
    const managed = actor.id !== user.id;
    const reader: Reader = {
      request,
      locale: await resolveServerLocale({
        request,
        override: typeof body.locale === "string" ? body.locale : null,
        userLocale: actor.locale ?? null,
      }),
      userLocale: actor.locale,
      timezone: actor.timezone,
    };
    const helpNow = () => unsavedReply(crisisReply(reader));
    // The profile's threads are read by its other guardians and one day by
    // the child: the writer's crisis does not belong there.
    if (plain && managed) return helpNow();

    let response: Response | null = null;
    let code: string | null = null;
    try {
      response = await route(request, ...rest);
      if (answered.has(response)) return markFixed(response);
      if (!response.ok) code = await refusalCode(response);
      if (!plain && !response.ok && code === null) return response;
    } catch (error) {
      code = thrownCode(error);
      if (!plain && code === null) throw error;
    }
    if (plain) return helpNow();

    const text = (failure: string) =>
      [
        coachErrorSentence(
          getServerTranslator(reader.locale).t,
          failure,
          managed,
        ),
        ...helplines(reader),
      ].join("\n\n");
    return code === null && response?.body
      ? guardStream(response, text, (messageId) =>
          offerUnder(reader, { user, actor }, messageId),
        )
      : unsavedReply(text(code ?? BROKEN_OFF));
  };
}
