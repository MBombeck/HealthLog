/**
 * OpenAPI route table for SMART Health Cards (`/api/health-cards`, #1437).
 *
 * A card is issued, never stored: the response carries the signed card and
 * its QR strings, and nothing about it can be read back later. The public key
 * set that verifies it is `/.well-known/jwks.json`, outside the API.
 */
import type { ZodOpenApiObject } from "zod-openapi";
import { z } from "zod/v4";

import {
  HEALTH_CARD_MAX_ITEMS,
  healthCardIssueSchema,
} from "@/lib/validations/health-cards";

import {
  dataEnvelope,
  errorEnvelope,
  malformedJsonResponse,
  SHARING_NOT_PERMITTED_DESCRIPTION,
  stdResponses,
} from "./shared";

const issueRequest = healthCardIssueSchema.meta({
  id: "HealthCardIssueRequest",
  description: `The record's own lab results and vaccinations to put on the card, by id: at least one item and at most ${HEALTH_CARD_MAX_ITEMS} in total. Every id must name a live row of the caller's record; one that does not refuses the whole card with 404 \`health-card.item-not-found\` rather than issuing a smaller one.`,
});

const issuer = z.string().meta({
  description:
    "The issuer URL a verifier reads the key set from: the instance's configured public https origin, no trailing slash.",
});

const status = z.object({
  issuer: issuer.nullable(),
  refusal: z.enum(["not_configured", "not_https"]).nullable().meta({
    description:
      "Why the instance cannot issue, null when it can: `not_configured` (no `APP_URL`) or `not_https` (the configured origin is plain http).",
  }),
});

const issued = z.object({
  jws: z.string().meta({
    description:
      'The card: a compact JWS (`ES256`, `zip: DEF`). Saved as a `.smart-health-card` file it is `{"verifiableCredential": [jws]}` with the type `application/smart-health-card`.',
  }),
  qr: z.array(z.string()).min(1).meta({
    description:
      "The card as `shc:/` QR strings: one when the JWS is at most 1195 characters, otherwise balanced chunks `shc:/i/n/…`, a form the specification has deprecated. Encode the `shc:/` prefix (and a chunk's `i/n/`) in byte mode and the digits in numeric mode.",
  }),
  issuer,
});

/** Owner only: a switched session (delegate, guardian) is refused. */
const ownerOnly = {
  "403": {
    description: SHARING_NOT_PERMITTED_DESCRIPTION,
    content: { "application/json": { schema: errorEnvelope } },
  },
};

export const healthCardPaths: ZodOpenApiObject["paths"] = {
  "/api/health-cards": {
    get: {
      tags: ["Records"],
      summary: "Whether this instance can issue SMART Health Cards",
      description:
        "A card names the instance's public https origin as its issuer. `issuer` is that origin, or null with the reason when the instance has none.",
      responses: {
        "200": {
          description: "The issuer status.",
          content: {
            "application/json": {
              schema: dataEnvelope(status, "HealthCardStatus"),
            },
          },
        },
        ...ownerOnly,
        ...stdResponses,
      },
    },
    post: {
      tags: ["Records"],
      summary: "Issue a SMART Health Card",
      description:
        "Signs a SMART Health Card (FHIR R4 bundle: a Patient, one Immunization per vaccination with its CVX code, one laboratory Observation per lab result with its LOINC code where known) with the instance's ES256 key, which verifiers find at `{issuer}/.well-known/jwks.json`. The card is not stored. Owner only: the caller's own record, never a delegate's or a guardian's. Needs the record's name (409 `health-card.name-missing`) and an https issuer (409 `health-card.issuer-unavailable`). A selected lab result with neither a value nor a result word is refused with 422 `health-card.empty-result`, and so is a vaccination whose vaccine has no CVX code (one written down by name, diphtheria alone, Tdap-IPV, hepatitis A with typhoid) with `health-card.vaccine-uncoded`: the card format allows no other way to name it. Rate-limited per account (20/h). Audits as `sharing.health_card.issued` with the counts and the key id.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: issueRequest } },
      },
      responses: {
        "201": {
          description: "The card.",
          content: {
            "application/json": {
              schema: dataEnvelope(issued, "HealthCardIssued"),
            },
          },
        },
        ...ownerOnly,
        "404": {
          description:
            "A selected item is not a live row of this record (`health-card.item-not-found`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The record has no name (`health-card.name-missing`), or the instance has no https issuer (`health-card.issuer-unavailable`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...malformedJsonResponse,
        ...stdResponses,
      },
    },
  },
};
