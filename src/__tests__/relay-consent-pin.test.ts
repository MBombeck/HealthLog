/**
 * What the push relay carries is pinned to the consent text that describes
 * it.
 *
 * The admin's switch and the app's card ask for consent to a described set
 * of pushes. In 1.49.0 the relay began to carry medication reminders while
 * both texts still said reminders stay on the device, and the text versions
 * stayed where they were: behaviour moved after the text was frozen, and
 * nothing noticed. This guard fingerprints what decides the relay's traffic
 * together with the English consent text, and holds the fingerprint against
 * `RELAY_CONSENT_TEXT_VERSION` and `RELAY_TERMS_VERSION`:
 *
 * - which alert kinds it carries and for whom, how long a push lives, which
 *   files hand pushes to it, which Live Activity events it may carry;
 * - the push kinds by class (the alert and silent `type`s), and what a dose
 *   confirmation can say (`RECORDED_OUTCOMES`);
 * - the occasions: every file outside the relay's senders that starts a
 *   relay push, with the functions it calls to do so (value imports from
 *   `OCCASION_MODULES`).
 *
 * The first version fingerprinted only the first group, and stayed green
 * while the relay began to send a `reopened` alert on every undo, a silent
 * sync on every dose change beside the confirmation, and one sync when a
 * device binds: none of that changed a kind, a lifetime or a sender file.
 *
 * When it fails, read the consent texts (`admin.pushRelay` in every locale,
 * the app's card) and `docs/integrations/push-relay.md` against the new
 * behaviour. Then one of two:
 *
 * - the text no longer says it truthfully: rewrite it in every locale and in
 *   the docs, raise both versions in `src/lib/push-relay/config.ts`
 *   (operators then confirm the new text once, devices see the card again),
 *   and append a `PINS` entry with the new version and the fingerprint the
 *   failure prints. Tell the app team: their card text has the same version.
 * - the text still covers it (a refactor that moved a call, a new push of a
 *   kind and on an occasion the text already names): append a `PINS` entry
 *   with the same version, the new fingerprint, and `covered`, saying what
 *   changed and which sentence covers it. Update the docs if they name
 *   occasions one by one.
 *
 * An entry never reuses a fingerprint, and a version repeats only with the
 * reason written down, so the pin cannot move unseen.
 *
 * A tripwire, not a proof: it cannot tell whether the text is right, only
 * that it was looked at when the behaviour changed.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import en from "../../messages/en.json";
import { relayCarries } from "@/lib/push-relay/apns-channel";
import {
  LIVE_ACTIVITY_EVENTS,
  LIVE_ACTIVITY_RELAY_EVENTS,
  RELAY_CONSENT_TEXT_VERSION,
  RELAY_TERMS_VERSION,
} from "@/lib/push-relay/config";
import {
  RECORDED_OUTCOMES,
  SYNC_EVENT,
} from "@/lib/push-relay/medication-pushes";
import { RELAY_CLASS_LIFETIME_S } from "@/lib/push-relay/relay-send";
import { WAKE_KINDS } from "@/lib/push-relay/wakes";
import { INTAKE_RECORDED_EVENT } from "@/lib/notifications/medication-intake-recorded";
import { EVENT_TYPES } from "@/lib/notifications/types";
import {
  readSourceText,
  scanSourceMatches,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

/**
 * Each consent text version, with the behaviour it describes. `covered`
 * marks a behaviour change the text already described (file header).
 */
const PINS: ReadonlyArray<{
  version: string;
  fingerprint: string;
  covered?: string;
}> = [
  {
    version: "2026-11-22",
    fingerprint:
      "fe6bc17f59cd82cf7ee0fccd9571455804fe947a5e02c66ce6ab14fb553398b7",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "8721fda3744b0ef680bf142132dfd1f7754affe1de95236ba914101023281020",
    covered:
      "The pin now also holds the push kinds, the confirmation outcomes and the occasions. Reviewed against what came after the text: the `reopened` alert on an undo, edit, move, delete, bulk delete or purge, the silent sync on every dose change beside the confirmation, the one sync when a device binds, the repeated Live Activity end. Each is an alert or a silent sync to the person's own device at the moment something changed, which the texts name: `seesWhen` (an alert, a silent sync or the end of a Live Activity), `seesTiming` and `dialogBody` (that something happened at that moment, when a dose is due), and the app's card (when your server sends you something, which can show when you take medication). The docs list each occasion and the hourly status request.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "3743ffff22d5e495365660d02acbef7d0ef14fe6121b3baec8b80eef1c012b80",
    covered:
      "The owed intake sync reads which devices a send spent budget on and which the relay refused (`budgetSpentBy`, `owedBy` from `wakes.ts`). No new kind and no new occasion: a silent push the relay refuses for its budget is no longer retried with the same envelope but owed, and the minute pass sends one fresh sync (or puts a wake's domains back) once the relay's window frees. That is the owed sync the texts already cover: a silent sync to the person's own device after a dose changed (`seesWhen`, `seesTiming`), now never more of them than before and never before the relay said it takes one.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "9f9fe47a4ef87b86fe16ca06f6360b4e52d41baae0a8cc666c6fcf2749765792",
    covered:
      "A Live Activity start's outbox row keeps the dose it was for (`dose` on the item in `relay-send.ts`), stored on this server and never sent. No new kind, no new occasion, nothing more on the wire: the start the texts already name (`seesWhen`, a Live Activity start or update) now goes at most once per dose, where a start for another dose could make an earlier dose start twice.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "70ccb2966630eb10b7bf7399b7e0e7b56e9af39e6f34f32573b743b40d0edf80",
    covered:
      "The consent text got shorter, not different, and what the relay carries did not change. The paragraph above the dialog's checkboxes (`dialogBody`) and the card's second sentence (`whatItSees`) are gone; their facts stay where an admin reads them before saying yes: the question and the card say the content is end-to-end encrypted and the relay sees when something is sent (`question.body`, `description`), `seesWhen` and `seesTiming` (when a dose is due) stay word for word under What the relay sees on the card, and the dialog's three lines link the relay terms (household use, not a medical service) and the privacy notice the admin confirms having read. The fingerprint now holds the texts that remain.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "6206e05a39c88ecf921b603b8959dca0e23ffae865b4626938a0f5a917490db7",
    covered:
      "A new alert kind, `SYNC_STALLED`: the person's own devices are told once that a daily source went quiet, at most once a day and only in their daytime, sealed like every other alert with the source key as its only data. No new class, lifetime, sender file or occasion: it goes through the dispatcher's alert path the texts already name (`seesWhen`, an alert, when and of which kind), and its timing says no more than that the server sent an alert at that moment.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "2d3a8453cbcecf99101e9f6d372e6f8ebd4900e81e59fbdb3f253319db9164cf",
    covered:
      "A new alert kind, `EMERGENCY_CARD_WALLET_READY`: the person's own iPhone is told once per Wallet pass (at most twice per person) that the emergency card can be added to Wallet, sealed like every other alert with no data beyond its kind. No new class, lifetime, sender file or occasion: it goes through the dispatcher's alert path the texts already name (`seesWhen`, an alert, when and of which kind), and its timing says no more than that the server sent an alert at that moment.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "c24cb56ef73ec32d3179a4799a126468b7c023d2f77c2b9c0c895405c9b79e0d",
    covered:
      "Two new occasions for the Live Activity end, and no new kind, class or lifetime: withdrawing the Live Activity or the relay consent ends the Activities the relay started on that device, and the pass ends them once the operator's switch is off (`live-activity-relay-end.ts`). Before, they stayed on the lock screen. It is the end the texts already name (`seesWhen`, the end of a Live Activity), sent with the statement the device signed when the Activity started, to the person's own device at the moment the consent or the switch changed. The docs list both occasions.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "bcc2ab7fb1642ee6aa3b5059e2f5201515c691ba5df9d7ab02fa7137f9718cbf",
    covered:
      "The device registration reaches the same end through `endRelayStartedActivitiesBeforeWithdrawal` in `live-activity-registration.ts`, which runs it best effort so the withdrawal is stored even when the end fails. Same occasion, same Live Activity end, nothing new on the wire.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "add2360b224d2ce54a09568ed16029f58a8576ec6dccbe190787eb93d424652e",
    covered:
      "Both forms of the withdrawal end together: the end lives in `live-activity-relay-end.ts`, and the registration reaches it best effort through `endRelayStartedActivitiesBeforeWithdrawal`. Same occasion, same Live Activity end, nothing new on the wire.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "9958f1ac8b99ebc074021e50e801e8724d2f91d24f554a5e4745d62a19376ef1",
    covered:
      "The silent sync that activates a new binding goes over the relay also on a server with its own APNs key, and the Live Activity pass sends it again, at most every half hour, while no push for the binding was accepted, instead of a start the relay refuses. Same kind, class and lifetime: the sync the texts already name (`seesWhen`, a silent push and when), sent to the person's own device that consented to the relay and to its Live Activities, at the moment it bound or would have got a start. The pass reaches it through `binding-activation.ts`, and a refused or dropped activation is not owed over this server's key. The docs say so where they list the sync.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "94dac723bace8aa4c92f4f217d89cdef77f14617f7acf774d94806ae6dfd0caf",
    covered:
      "Check-up, appointment, treatment-series and cycle reminders travel over the relay; only the mood reminder stays off it, because it is the only one of them the app plans itself. No new class, lifetime, sender file or occasion: each is an alert to the person's own device, which `seesWhen` names (an alert, when and of which kind), sealed, so neither the relay nor Apple can tell a cycle reminder from a check-up. They go out at an hour the person or the server set, so their timing says less than the medication reminder's, which `seesTiming` describes. The docs named these reminders as staying on the phone and say now that they travel.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "1d2943a1f00c3e6f452c7d97b0827ae54bbcc16311b718bd144852c18f7eb070",
    covered:
      "The silent wake after a server-side sync also goes out for a workout history from Oura or Garmin, which reached the phone only with the next hourly workout (`noteDataChanged` in `oura/sync-workouts.ts` and `garmin/sync-workouts.ts`). Same kind, class and lifetime, coalesced and budgeted like every other: the wake the texts already name (`seesWhen`, a silent sync) and the docs list (a server-side sync stored new readings), to the person's own device at the moment something was stored.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "d4b4ce491259f4477b43671c509abbaaa5f2640c2c1973bde774a0c190c6dd75",
    covered:
      "The manual SparkyFitness sync route (`app/api/sparkyfitness/sync/route.ts`) wraps its run in `withDataChangeOrigin` so the existing `DATA_CHANGED` silent nutrition wake does not fire back to the device that triggered the sync, matching every sibling provider sync route. No new push kind, class, lifetime or sender file: it uses the existing silent sync wake (`seesWhen`, a silent sync and when) already sent for server-side nutrition syncs.",
  },
  {
    version: "2026-11-22",
    fingerprint:
      "c93b7ddc64bad78ee5f8304a675549c5f3a9e7f8548b23fd807b38a896b2b5d7",
    covered:
      "The confirmation of a dose names the slot the dose answers, or none for an additional take, where it named the stored time of the row (`announceRecorded`). The slot is inside the sealed part as before. No new kind and no new occasion, and fewer alerts than before: an undone dose whose slot is not open again sends the silent sync alone. The texts name both, an alert or a silent sync at the moment something changed (`seesWhen`, `seesTiming`).",
  },
];

/**
 * The modules whose exports start a relay push from something that happened
 * (a dose recorded or undone, a binding, new readings, a pass of a job).
 * Their senders inside are the first group; their importers are the
 * occasions.
 */
const OCCASION_MODULES = [
  "@/lib/notifications/medication-intake-recorded",
  "@/lib/notifications/medication-intake-sync",
  "@/lib/notifications/live-activity-answered",
  "@/lib/notifications/live-activity-end",
  "@/lib/push-relay/medication-pushes",
  "@/lib/push-relay/live-activity",
  "@/lib/push-relay/live-activity-relay-end",
  "@/lib/push-relay/data-changed",
  "@/lib/push-relay/healthkit-catch-up",
  "@/lib/push-relay/wakes",
] as const;

/** A named value import: `import { a, b as c, type D } from "<module>"`. */
const NAMED_IMPORT =
  /import\s+(type\s+)?\{([^}]*)\}\s*from\s*"(@\/lib\/[^"]+)"/g;

/** The calls that hand a push to the relay, directly or through a helper. */
const RELAY_SEND_CALL =
  /\b(sendSealed|sendRelayItems|sendWake|sendSealedIntakeSync|sendSealedIntakeRecorded|sendApnsChannel)\(/g;

function carriedMatrix() {
  const device = { id: "device" };
  return EVENT_TYPES.map((eventType) => {
    const base = { title: "t", message: "m", eventType };
    const own = relayCarries(base, device, new Set(["device"]));
    const ownNotChosen = relayCarries(base, device, new Set());
    const guardian = relayCarries(
      { ...base, recordUserId: "record", recipientUserId: "guardian" },
      device,
      new Set(["device"]),
    );
    return [eventType, own, ownNotChosen, guardian];
  });
}

function senderFiles(): string[] {
  const matches = scanSourceMatches(
    join(process.cwd(), "src", "lib"),
    RELAY_SEND_CALL,
    {
      fileFloor: 500,
      matchFloor: 8,
      stripComments: true,
      include: (rel) => !rel.includes("__tests__"),
    },
  );
  return [...new Set(matches.map((m) => m.file))].sort();
}

/**
 * Every source file that imports a function from an occasion module, with the
 * functions: `file: a, b`. Types and constants (SCREAMING_CASE) are left out;
 * they start nothing.
 */
function occasions(): string[] {
  const modules = new Set<string>(OCCASION_MODULES);
  const lines: string[] = [];
  for (const rel of walkSourceFiles("src", { floor: 2000 })) {
    if (rel.includes("__tests__") || rel.startsWith("generated/")) continue;
    const source = stripComments(readSourceText(`src/${rel}`));
    const names = new Set<string>();
    for (const m of source.matchAll(NAMED_IMPORT)) {
      if (m[1] || !modules.has(m[3]!)) continue;
      for (const raw of m[2]!.split(",")) {
        const name = raw
          .trim()
          .split(/\s+as\s+/)[0]!
          .trim();
        if (!name || name.startsWith("type ")) continue;
        if (/^[A-Z0-9_]+$/.test(name)) continue;
        names.add(name);
      }
    }
    if (names.size > 0) lines.push(`${rel}: ${[...names].sort().join(", ")}`);
  }
  return lines.sort();
}

function fingerprint(): string {
  const relay = en.admin.pushRelay;
  const material = {
    carried: carriedMatrix(),
    lifetimes: RELAY_CLASS_LIFETIME_S,
    senders: senderFiles(),
    liveActivity: [...LIVE_ACTIVITY_EVENTS, ...LIVE_ACTIVITY_RELAY_EVENTS],
    kinds: {
      alert: [INTAKE_RECORDED_EVENT],
      silent: [SYNC_EVENT, ...WAKE_KINDS],
    },
    outcomes: RECORDED_OUTCOMES,
    occasions: occasions(),
    // What an admin reads before and while consenting: the card's sentence,
    // the question, what the relay sees (with the timing), the three
    // confirmations and what turning it off does.
    text: [
      relay.description,
      relay.question.body,
      relay.seesWhen,
      relay.seesTiming,
      relay.acceptTerms,
      relay.readPrivacy,
      relay.householdOnly,
      relay.disableBody,
    ],
  };
  return createHash("sha256").update(JSON.stringify(material)).digest("hex");
}

describe("relay consent pin", () => {
  it("finds the relay senders it fingerprints", () => {
    // An empty match set would pin nothing and pass forever.
    expect(senderFiles().length).toBeGreaterThanOrEqual(8);
    expect(carriedMatrix().length).toBe(EVENT_TYPES.length);
  });

  it("finds the occasions, the late ones included", () => {
    const found = occasions();
    expect(found.length).toBeGreaterThanOrEqual(20);
    // The three that changed after the text froze and that the first pin
    // did not see: the undo writers, the binding sync, the answered end.
    expect(found).toContain(
      "lib/medications/delete-intake-event.ts: reopenedEventOf",
    );
    expect(found).toContain("lib/push-relay/binding.ts: activateRelayBinding");
    expect(
      found.some((l) => l.startsWith("lib/jobs/push-live-activity.ts:")),
    ).toBe(true);
    expect(RECORDED_OUTCOMES).toContain("reopened");
  });

  it("raises the consent version whenever what the relay carries changes", () => {
    const current = fingerprint();
    const last = PINS[PINS.length - 1]!;
    expect(
      { version: RELAY_CONSENT_TEXT_VERSION, fingerprint: current },
      "What the relay carries, when it sends, or its consent text changed. Read the texts and the docs against it, then raise both versions or record why the text covers it, and append a PINS entry (see the file header).",
    ).toEqual({ version: last.version, fingerprint: last.fingerprint });
    expect(RELAY_TERMS_VERSION).toBe(RELAY_CONSENT_TEXT_VERSION);
  });

  it("never reuses a fingerprint, and repeats a version only with its reason", () => {
    expect(new Set(PINS.map((p) => p.fingerprint)).size).toBe(PINS.length);
    PINS.forEach((pin, i) => {
      const repeats = PINS.slice(0, i).some((p) => p.version === pin.version);
      expect(
        repeats ? (pin.covered ?? "").length > 40 : pin.covered === undefined,
        `PINS[${i}] (${pin.version}): a repeated version needs \`covered\`, a new one must not have it`,
      ).toBe(true);
    });
  });
});
