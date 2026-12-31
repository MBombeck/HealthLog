/**
 * OpenAPI route table — the setup flow and the module tour.
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`.
 * The request schemas come from `src/lib/onboarding/tour-progress.ts`,
 * `src/lib/validations/onboarding.ts` and
 * `src/lib/validations/onboarding-needs.ts` so the wire contract stays
 * single-source with the runtime parsers.
 *
 * v1.39 — one flow. The needs-based setup (`answers` → `complete` →
 * `restart`) replaced the four-checkpoint wizard, whose `POST
 * /api/onboarding/step` is gone with it; `complete` is the one completion
 * write, and it now also seeds the dashboard order from the answers.
 *
 * v1.18.6 — the resumable module-tour contract the iOS client mirrors:
 * a fire-and-forget progress checkpoint plus the coarse completion
 * flip. The resume point also rides `GET /api/auth/me` as
 * `onboardingTourProgress`.
 */
import { z } from "zod/v4";
import type { ZodOpenApiObject } from "zod-openapi";

import {
  ONBOARDING_FIRST_RESULT_TASKS,
  ONBOARDING_MEDICATION_ANSWERS,
  ONBOARDING_RECORD_TARGETS,
  ONBOARDING_SOURCE_KEYS,
  ONBOARDING_STEP_IDS,
  ONBOARDING_STEP_STATUSES,
  ONBOARDING_VISIT_ANSWERS,
} from "@/lib/onboarding/needs";
import { tourProgressSchema } from "@/lib/onboarding/tour-progress";
import { MEDICINE_REGISTRY_CHOICES } from "@/lib/medications/leaflet-registries";
import { ONBOARDING_AREA_KEYS } from "@/lib/modules/registry";
import { onboardingCompleteSchema } from "@/lib/validations/onboarding";
import { DATE_ONLY_DOC_TIME_ZONE } from "@/lib/validations/date-only";
import {
  onboardingAnswerSchema,
  onboardingRestartSchema,
} from "@/lib/validations/onboarding-needs";
import {
  dataEnvelope,
  errorEnvelope,
  notFoundResponse,
  recordRefusal,
  stdResponses,
} from "./shared";
import { isoDateTime } from "@/lib/validations/datetime";
import { CHECKLIST_EXTRA_IDS } from "@/lib/onboarding/checklist-extras";

/* ── v1.39: the needs-based flow ─────────────────────────────────────── */

const onboardingNeedsResource = z
  .object({
    recordTarget: z
      .enum(ONBOARDING_RECORD_TARGETS)
      .nullable()
      .describe("Q1 — whose record this is. Null until answered."),
    areas: z
      .array(z.enum(ONBOARDING_AREA_KEYS))
      .describe(
        "Q2 — the areas to keep an eye on. Each one maps to at least one module through `ONBOARDING_AREA_MODULES`; the map is the server's, and a client must not re-derive it.",
      ),
    medication: z
      .enum(ONBOARDING_MEDICATION_ANSWERS)
      .nullable()
      .describe("Q3 — medication on a schedule."),
    sources: z
      .array(z.enum(ONBOARDING_SOURCE_KEYS))
      .describe("Q4 — where the readings come from today."),
    visit: z
      .enum(ONBOARDING_VISIT_ANSWERS)
      .nullable()
      .describe("Q5 — a doctor's visit coming up."),
    units: z
      .object({
        glucoseUnit: z.enum(["mg/dL", "mmol/L"]).nullable(),
        unitPreference: z.enum(["metric", "imperial"]).nullable(),
        timezone: z
          .string()
          .nullable()
          .describe(
            '1.49 — the IANA time zone confirmed on the "Region & units" screen, as given. `timezone` on the account payload is the value every surface reads.',
          ),
        medicineRegistry: z
          .enum(MEDICINE_REGISTRY_CHOICES)
          .nullable()
          .describe(
            "1.49 — the medicine registry chosen on the same screen (asked only when medication was chosen), as given. `medicineRegistry` on the account payload is the value the medication read uses.",
          ),
      })
      .describe(
        'Q6 ("Region & units" since 1.49, id unchanged) — the answers as given. NOT the source of truth for display: the account payload\'s columns are, and the answers step writes them. This records what the flow was told.',
      ),
  })
  .meta({
    id: "OnboardingNeeds",
    description:
      "The setup answers as given. Every field is null or empty until its question is answered.",
  });

const onboardingStepResource = z
  .object({
    id: z.enum(ONBOARDING_STEP_IDS),
    status: z.enum(ONBOARDING_STEP_STATUSES),
  })
  .meta({
    id: "OnboardingStepState",
    description:
      "One step of the setup flow. The ids are stable; a client that meets one it does not know SKIPS it rather than refusing the list, so the flow may grow a screen without a client release.\n\n`units` carries one resolution the others do not: a record whose account already holds BOTH unit preferences reads as `done` whether or not the question was ever put, which is what stops the flow re-asking a value the account holds.\n\n1.49 adds two follow-ups after `confirm`: `reminders` (where reminders arrive; for a medication schedule or a mood or cycle area) and `ai` (the Coach, yes or no; only while `offers.ai`). Neither holds the setup open for a client that skips them: a follow-up that does not apply reads `skipped`, and a ledger confirmed before 1.49 reads both as `skipped`.",
  });

const onboardingFirstResultResource = z
  .object({
    task: z.enum(ONBOARDING_FIRST_RESULT_TASKS),
    target: z
      .string()
      .nullable()
      .describe(
        "What the task is about — a source key for a connection, an area key for a reading. Null for the medication task.",
      ),
    completedAt: isoDateTime()
      .nullable()
      .describe("When the offered task produced its result, or null."),
  })
  .meta({
    id: "OnboardingFirstResult",
    description:
      "The one task the flow offered at the end, and whether it produced its result.",
  });

export const onboardingStateResource = z
  .object({
    steps: z.array(onboardingStepResource),
    needs: onboardingNeedsResource,
    completedAt: isoDateTime()
      .nullable()
      .describe(
        "When the needs flow was completed. Distinct from the account payload's `onboardingCompletedAt`, which stays the first-run redirect's gate: `POST /api/onboarding/restart` clears this one and leaves that one alone.",
      ),
    firstResult: onboardingFirstResultResource.nullable(),
    offers: z
      .object({
        ai: z
          .boolean()
          .describe(
            "The server offers this record the Coach: available, waiting only for the person's consent, or waiting for a provider the person may set up. Never while the operator or the person switched it off. The `ai` step applies only while true.",
          ),
      })
      .meta({
        id: "OnboardingOffers",
        description:
          "1.49 — the server facts the conditional follow-up steps depend on, resolved on the server so no client recomputes them.",
      }),
  })
  .meta({
    id: "OnboardingState",
    description:
      "The needs-based setup flow for one record. Always present on the account payload — a record that never entered the flow reads as empty answers and every step `pending`, so a client branches on the step statuses rather than on the field's existence. On the account payload it describes the ACTIVE record, so a client under an account switch reads the same record its counts and module map describe; under a scoped grant the answers come back empty.",
  });

const onboardingStateEnvelope = dataEnvelope(
  z.object({ onboarding: onboardingStateResource }),
  "OnboardingStateEnvelope",
);

const onboardingAnswerRequest = onboardingAnswerSchema.meta({
  id: "OnboardingAnswerRequest",
  description:
    "One step, answered or deliberately passed. The union has an arm per step id plus a skip arm for the eight steps that may be passed (the two 1.49 follow-ups `reminders` and `ai` carry no payload: their settings have their own routes) — `who` is the one required question, and `confirm` / `done` are acknowledgements rather than questions, so none of the three has a skip arm. Every arm is strict: an unknown key is a 422, and a skip may never carry an answer.",
});

const onboardingRestartRequest = onboardingRestartSchema.meta({
  id: "OnboardingRestartRequest",
  description: "No input beyond the session. Send `{}`.",
});

const tourProgressResource = tourProgressSchema.meta({
  id: "TourProgress",
  description:
    "Resumable module-tour progress point. `lastStopId` seeds the resume index; `status` is the running/terminal state.",
});

const tourUpdateRequest = z
  .object({
    completed: z
      .boolean()
      .optional()
      .describe(
        "Flip the coarse completion flag. `false` is a replay reset and clears the stored progress point.",
      ),
    outcome: z
      .enum(["completed", "skipped"])
      .optional()
      .describe("Informational — distinguishes reaching the end from a skip."),
    progress: tourProgressResource
      .optional()
      .describe(
        "Mid-tour resume checkpoint. May arrive alone or with `completed`.",
      ),
  })
  .meta({
    id: "TourUpdateRequest",
    description:
      "Update the module-tour state. Provide `completed` and/or `progress`.",
  });

const tourUpdateResponse = z
  .object({
    onboardingTourCompleted: z.boolean(),
    progress: tourProgressResource.nullable(),
  })
  .meta({
    id: "TourUpdateResponse",
    description:
      "The persisted completion flag and resume point after the write.",
  });

const disclaimerAckRequest = z
  .object({
    version: z
      .string()
      .min(1)
      .max(64)
      .describe(
        "The disclaimer copy version the client rendered. A freshness signal only — the server pins and persists its own canonical version.",
      ),
  })
  .meta({
    id: "DisclaimerAckRequest",
    description:
      "Acknowledge the one-time medical disclaimer shown at onboarding.",
  });

const disclaimerAckResponse = z
  .object({
    acknowledgedVersion: z
      .string()
      .describe("The canonical disclaimer version the server stamped."),
  })
  .meta({
    id: "DisclaimerAckResponse",
    description: "The persisted disclaimer acknowledgment version.",
  });

const onboardingCompleteRequest = onboardingCompleteSchema(
  DATE_ONLY_DOC_TIME_ZONE,
).meta({
  id: "OnboardingCompleteRequest",
  description:
    "The completion stamp's body. `managedRecordId` (v1.39) names the managed record the answers were given for — see the field. The profile fields are the legacy half: every one optional, only a truthy value is written — sending `heightCm: 0` or an empty `displayName` leaves the column alone rather than clearing it, and there is no way to CLEAR a field through this endpoint. `dateOfBirth` is a free string parsed with `new Date(...)`: an unparseable value is silently ignored, not refused. The web flow writes its profile through `PUT /api/auth/profile` instead.",
});

const checklistExtraPresence = z.object({
  applies: z
    .boolean()
    .describe(
      "Whether the part means anything for this record: inside a managed profile only the guardian's parts (emergency card, care feed, report schedule) apply.",
    ),
  done: z.boolean().describe("Whether it is already set up."),
});

const checklistExtrasResource = z
  .object(
    Object.fromEntries(
      CHECKLIST_EXTRA_IDS.map((id) => [id, checklistExtraPresence]),
    ) as Record<
      (typeof CHECKLIST_EXTRA_IDS)[number],
      typeof checklistExtraPresence
    >,
  )
  .meta({
    id: "OnboardingChecklistExtras",
    description:
      "Presence of the optional parts of a first setup. Existence and counts only, never contents.",
  });

export const onboardingPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/onboarding/extras": {
    get: {
      tags: ["Onboarding"],
      summary: "Presence of the optional parts of a first setup",
      deprecated: true,
      description:
        "Deprecated, removed in 2.0: the web app no longer reads it, and it answers as before until then. Whether each optional part of a first setup applies to the active record and whether it is set up: emergency card, care calendar feed, sharing, imports, doctor report schedule, the iPhone app. The record's owner, or a managed profile's guardian; a delegate on an adult's record is refused (403).",
      responses: {
        "200": {
          description: "One entry per part.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                checklistExtrasResource,
                "OnboardingChecklistExtrasEnvelope",
              ),
            },
          },
        },
        ...recordRefusal(),
        ...stdResponses,
      },
    },
  },
  "/api/onboarding/answers": {
    patch: {
      tags: ["Onboarding"],
      summary: "Save one answer of the needs-based setup flow",
      description:
        "Persists one step of the setup questionnaire the moment it is answered, so leaving and returning resumes at the same step. The body names the step and carries either its answer or `status: \"skipped\"`; the two can never ride together.\n\nIdempotent. The stored state is computed by a pure function of the row and the body, so sending the same step twice writes the same value and the second write changes nothing a reader can see — including the first-result completion instant, which is kept from the existing row rather than re-taken. There is no ordering contract: steps may be answered, re-answered and passed in any order, which is what makes a back button work.\n\nThe `units` step is the one answer with a consequence outside this state: it writes the record's `glucoseUnit` and `unitPreference`, which every display surface already reads, and records the answer beside them. Its fields, all optional: `glucoseUnit` (`mg/dL` | `mmol/L`, nullable), `unitPreference` (`metric` | `imperial`, nullable), `timezone` (an IANA zone) and `medicineRegistry`; an omitted field leaves the recorded answer alone, an explicit `null` clears a unit.\n\n`sources` is additive (1.50): the answered list is merged into the recorded one as a set and never replaces it, so the web (the services it connected) and the app (Apple Health) each add their own and neither erases the other's. Which device holds which permission is the app's business, not this record's.\n\nThe server confirms the flow itself (1.50). When a write leaves no screen of the pinned flow owed (`currentStep` null on `GET /api/setup`) and the account is not stamped yet, the same request passes the questions this flow does not show, stamps the account (`onboardingCompletedAt`, which ends the first-run redirect), derives the module map once, and answers the state after that. A client only answers its screens; it never calls a separate confirm. For \"someone I look after\" the `profile` screen is the `confirm` step: send `managedRecordId` with it when a profile was created, so the answers land on that record (same checks and refusals as `POST /api/onboarding/complete`: 404, 422), or send it without one, which confirms and derives onto nobody.\n\nCookie or wildcard Bearer, and the CALLER's own record only: a request made while the session is acting on somebody else's record is refused with 403 `sharing.not_permitted` at every grant level, so a delegate can never write another record's setup. Rate-limited to 120 writes per 10 minutes per account.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: onboardingAnswerRequest } },
      },
      responses: {
        "200": {
          description: "The full setup state after the write.",
          content: {
            "application/json": { schema: onboardingStateEnvelope },
          },
        },
        "413": {
          description: "Body exceeds 16 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description: "`Content-Type` is not `application/json`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        ...notFoundResponse(
          "Managed record",
          "onboarding.complete.recordNotFound",
        ),
        "422": {
          description:
            "The body did not validate. `meta.errorCode` = `onboarding.answers.invalid`, with every issue on the wire.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 120 answer writes in 10 minutes. `meta.errorCode` = `onboarding.answers.rateLimited`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/onboarding/restart": {
    post: {
      tags: ["Onboarding"],
      summary: "Ask the setup questions again",
      description:
        "\"Set up again\", from Settings. Puts every step back to `pending`, clears the flow's own completion stamp, and clears the derivation marker so the next `POST /api/onboarding/complete` may derive a module map again.\n\nIt writes no module state at all: the ordering-versus-removal decision says a re-run never turns off a module somebody turned on by hand, and the protection against the second derivation lives in the merge rather than here. It also keeps the answers, as the prefill for the re-run, keeps a first result that really happened, and leaves the account payload's `onboardingCompletedAt` alone so nobody is pushed back through the first-run redirect.\n\nCookie or wildcard Bearer, own record only — same refusal under a switch as the answers route. Rate-limited to 10 restarts per 10 minutes per account.",
      requestBody: {
        // The route accepts an absent body and treats it as `{}`; the schema
        // is strict, so a body that carries anything is a 422.
        required: false,
        content: { "application/json": { schema: onboardingRestartRequest } },
      },
      responses: {
        "200": {
          description: "The reset setup state.",
          content: {
            "application/json": { schema: onboardingStateEnvelope },
          },
        },
        "413": {
          description: "Body exceeds 4 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description: "`Content-Type` is not `application/json`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "The body carried a field. `meta.errorCode` = `onboarding.restart.invalid`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 10 restarts in 10 minutes. `meta.errorCode` = `onboarding.restart.rateLimited`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/onboarding/complete": {
    post: {
      tags: ["Onboarding"],
      summary: "Stamp onboarding as complete, and derive the module map",
      description:
        "Since 1.50 the setup flow is confirmed by `PATCH /api/onboarding/answers` once its last owed screen is answered; a client of the flow does not call this route. It stays for \"finish later\" (stamp the account without answers, which ends the first-run redirect) and for callers that confirm explicitly.\n\nMarks onboarding finished and saves whatever profile fields came with it, then clears the proxy-readable pending cookie so the next navigation stops redirecting to `/onboarding`.\n\nv1.39 — this is the needs-based flow's confirm endpoint. For a record that FINISHED the questions — every one of them answered or deliberately passed — it derives that record's module map from the answers and applies it, ONCE: the derivation marker is what stops a second confirm re-applying the questionnaire over decisions taken in Settings since, and `POST /api/onboarding/restart` clears the marker when the person asks for the questions again. The merge is one-directional — a module the answers name is switched on, a module they do not name is switched off only where the record does not already carry an explicit on and holds no data in that domain. Never switched off are the modules a connection fills on its own (`glucose`, `sleep`, `recovery`, `workouts`, `environment`) and `vaccinations`, which no question asks about, and a skipped areas question switches nothing off: those keys stay absent, which reads as the default. The `cycle` key is not written here at all: it delegates to the cycle profile, which this route sets to `true` when the cycle area was chosen and never to `false`. In the same derivation the dashboard order is seeded from the answers — the tiles of the chosen areas (and the medication tile for a schedule) move to the front and are made visible — but only while the layout column is still unset, so a person who already arranged their tiles is never clobbered. A half-answered flow derives nothing and is not stamped as complete.\n\nThe response carries `onboarding` beside `completed`; a caller that never entered the needs flow gets the fixed acknowledgement alone — it stamps the completion whatever the answers say, re-stamps on every call rather than refusing a second one, and enforces no rate limit of its own. The legacy half writes no audit row; the needs half writes one (`user.modules.update`) when it derives, because that is the same column the dedicated modules route audits.\n\nCookie or wildcard Bearer; `userId` is never read from the body.\n\n`managedRecordId` — \"someone I look after\". The answers were given for the profile the confirm screen created, so the derivation and the seed land on THAT record through the same record-keyed write the guardian's modules route uses, its setup row is written as finished, and the caller's own record is stamped complete and latched with its map untouched. A managed record the caller does not actively guard, a record that is not a managed profile, or an id that does not exist all answer 404 with nothing stamped; a body naming a record when Q1 was not `someone-else` is a 422. With Q1 = `someone-else` and NO record id, the flow completes and latches without deriving anything onto anybody: there is no record the answers describe yet, and they never describe the guardian's.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: onboardingCompleteRequest } },
      },
      responses: {
        "200": {
          description:
            "Onboarding stamped complete. `completed` is the fixed acknowledgement — it does not echo the profile fields that were saved. `onboarding` is present only for a record that entered the needs-based flow, and carries the state after the derivation.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  completed: z.literal(true),
                  onboarding: onboardingStateResource.optional(),
                }),
                "OnboardingCompleteEnvelope",
              ),
            },
          },
        },
        "404": {
          description:
            "`managedRecordId` names no managed profile the caller actively guards — missing, not a managed record, or not theirs; one answer for all three. `meta.errorCode` = `onboarding.complete.recordNotFound`. Nothing was stamped.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 64 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description: "`Content-Type` is not `application/json`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "The body did not validate (`meta.errorCode` = `onboarding.complete.invalid`; single-message, not the multi-issue envelope), or `managedRecordId` was sent for answers that were not given for somebody else's record — Q1 was `me` or `both` (`meta.errorCode` = `onboarding.complete.recordTargetMismatch`; nothing stamped).",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/onboarding/disclaimer": {
    post: {
      tags: ["Onboarding"],
      summary: "Acknowledge the one-time medical disclaimer",
      description:
        "Stamps the user's medical-disclaimer acknowledgment. Idempotent: a repeat acknowledgment of the same version refreshes the timestamp. The body version is a freshness signal so a stale shell cannot record copy it never rendered; the server persists its own canonical version.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: disclaimerAckRequest } },
      },
      responses: {
        "200": {
          description: "Disclaimer acknowledged.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                disclaimerAckResponse,
                "DisclaimerAckEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/onboarding/tour": {
    post: {
      tags: ["Onboarding"],
      summary: "Update module-tour completion + resume point",
      description:
        "Persists the module-tour state. The client posts a fire-and-forget `progress` checkpoint on each step so a reload resumes at the right module, and a terminal `completed:true` with `outcome` when the tour ends. `completed:false` is a replay reset that also clears the resume point.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: tourUpdateRequest } },
      },
      responses: {
        "200": {
          description: "Tour state updated.",
          content: {
            "application/json": {
              schema: dataEnvelope(tourUpdateResponse, "TourUpdateEnvelope"),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
};
