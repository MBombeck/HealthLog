import { describe, expect, it } from "vitest";
import {
  EXTERNAL_CALLS_MAX,
  EXTERNAL_CALLS_PLAIN_MAX,
  WideEventBuilder,
} from "../event-builder";

describe("WideEventBuilder.setHttp", () => {
  it("stores plain http metadata as-is", () => {
    const evt = new WideEventBuilder("http");
    evt.setHttp({
      method: "GET",
      path: "/api/health",
      route: "/api/health",
      status: 200,
    });
    const json = evt.toJSON();
    expect(json.http).toMatchObject({
      method: "GET",
      path: "/api/health",
      route: "/api/health",
      status: 200,
    });
  });

  // Fix-J (v1.4.25, sec-C1): WITHINGS_WEBHOOK_SECRET lands in
  // http.path on every request without this scrub. Verify the redaction
  // is applied at setHttp time so the secret never reaches stdout, the
  // in-memory ring buffer, or Loki.
  it("redacts Withings webhook secret from http.path and http.route", () => {
    const evt = new WideEventBuilder("http");
    evt.setHttp({
      method: "POST",
      path: "/api/withings/webhook/test-secret",
      route: "/api/withings/webhook/test-secret",
      status: 200,
    });
    const http = evt.toJSON().http;
    expect(http?.path).toBe("/api/withings/webhook/[REDACTED]");
    expect(http?.route).toBe("/api/withings/webhook/[REDACTED]");
  });

  it("preserves trailing path segments after the redacted secret", () => {
    const evt = new WideEventBuilder("http");
    evt.setHttp({
      method: "GET",
      path: "/api/withings/webhook/sup3r-secr3t/verify",
      route: "/api/withings/webhook/[token]/verify",
      status: 200,
    });
    const http = evt.toJSON().http;
    expect(http?.path).toBe("/api/withings/webhook/[REDACTED]/verify");
    // The Next.js route template `[token]` does not match the
    // path-segment rule's `<segment>` shape boundary (the brackets are
    // treated as a regular segment), so it is still redacted; either
    // shape is acceptable since the goal is to never leak the secret.
    expect(http?.route).toBe("/api/withings/webhook/[REDACTED]/verify");
  });

  it("does not over-redact unrelated paths", () => {
    const evt = new WideEventBuilder("http");
    evt.setHttp({
      method: "GET",
      path: "/api/measurements/123",
      route: "/api/measurements/[id]",
      status: 200,
    });
    const http = evt.toJSON().http;
    expect(http?.path).toBe("/api/measurements/123");
    expect(http?.route).toBe("/api/measurements/[id]");
  });

  it("still scrubs query-string secrets via the existing rule", () => {
    const evt = new WideEventBuilder("http");
    evt.setHttp({
      method: "POST",
      path: "/api/withings/webhook?secret=abc123",
      route: "/api/withings/webhook",
      status: 200,
    });
    const http = evt.toJSON().http;
    expect(http?.path).toBe("/api/withings/webhook?secret=[REDACTED]");
    expect(http?.route).toBe("/api/withings/webhook");
  });

  it("preserves other http fields verbatim", () => {
    const evt = new WideEventBuilder("http");
    evt.setHttp({
      method: "POST",
      path: "/api/withings/webhook/leak",
      route: "/api/withings/webhook/leak",
      status: 200,
      user_agent: "WithingsClient/1.0",
      ip: "10.0.0.1",
      content_length: 42,
      response_size: 17,
    });
    const http = evt.toJSON().http;
    expect(http).toMatchObject({
      method: "POST",
      path: "/api/withings/webhook/[REDACTED]",
      route: "/api/withings/webhook/[REDACTED]",
      status: 200,
      user_agent: "WithingsClient/1.0",
      ip: "10.0.0.1",
      content_length: 42,
      response_size: 17,
    });
  });

  it("handles an undefined http payload without throwing", () => {
    const evt = new WideEventBuilder("http");
    evt.setHttp(undefined);
    expect(evt.toJSON().http).toBeUndefined();
  });
});

describe("WideEventBuilder.capStatusLevel", () => {
  it("derives error from a 5xx by default", () => {
    const evt = new WideEventBuilder("http");
    evt.finish(502);
    expect(evt.toJSON().level).toBe("error");
  });

  it("keeps a capped 5xx at warn", () => {
    const evt = new WideEventBuilder("http");
    evt.capStatusLevel("warn");
    evt.finish(502);
    expect(evt.toJSON().level).toBe("warn");
  });

  it("does not lower an explicit elevation", () => {
    const evt = new WideEventBuilder("http");
    evt.capStatusLevel("warn");
    evt.elevateLevel("error");
    evt.finish(502);
    expect(evt.toJSON().level).toBe("error");
  });

  it("leaves a 4xx at warn under the cap", () => {
    const evt = new WideEventBuilder("http");
    evt.capStatusLevel("warn");
    evt.finish(422);
    expect(evt.toJSON().level).toBe("warn");
  });
});

describe("WideEventBuilder — bounded external calls", () => {
  it("lists failures beyond the share of plain successes, and counts the rest", () => {
    const evt = new WideEventBuilder("background");
    for (let i = 0; i < 500; i++) {
      evt.addExternalCall({
        service: "google-health",
        method: `page=${i}`,
        duration_ms: 1,
        status: 200,
      });
    }
    evt.addExternalCall({
      service: "google-health",
      method: "page=500",
      duration_ms: 1,
      status: 503,
      error: "transient HTTP 503",
    });
    const event = evt.toJSON();
    expect(event.external_calls).toHaveLength(EXTERNAL_CALLS_PLAIN_MAX + 1);
    expect(event.external_calls!.at(-1)).toMatchObject({ status: 503 });
    expect(event.external_calls_omitted).toBe(500 - EXTERNAL_CALLS_PLAIN_MAX);

    for (let i = 0; i < 1000; i++) {
      evt.addExternalCall({
        service: "google-health",
        method: `retry=${i}`,
        duration_ms: 1,
        status: 429,
        note: "rate_limited_retrying_in_ms=2000",
      });
    }
    const after = evt.toJSON();
    expect(after.external_calls).toHaveLength(EXTERNAL_CALLS_MAX);
    expect(after.external_calls_omitted).toBe(
      500 -
        EXTERNAL_CALLS_PLAIN_MAX +
        1000 -
        (EXTERNAL_CALLS_MAX - EXTERNAL_CALLS_PLAIN_MAX - 1),
    );
  });
});
