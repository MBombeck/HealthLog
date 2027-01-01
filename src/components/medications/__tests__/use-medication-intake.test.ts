import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueryClient } from "@tanstack/react-query";

import { toast } from "sonner";
import {
  intakeToastOptions,
  runLogIntake,
  runRecordIntake,
  runUndoIntake,
} from "@/components/medications/use-medication-intake";
import { queryKeys } from "@/lib/query-keys";

/**
 * v1.12.2 — the shared intake orchestration consumed by both the generic
 * `<MedicationCard>` and the `<Glp1MedicationCard>`. The two cards used to
 * inline their own `recordIntake`, and the GLP-1 copy never gained the
 * v1.11.3 failure-toast (C1) or the Undo action (C2): a failed POST was
 * swallowed silently and the success toast had no Undo.
 *
 * Because both cards now call the same `runRecordIntake`, these tests
 * proving C1 + C2 fire on the shared path are the proof that the GLP-1 card
 * behaves identically to the generic one — there is no second copy left to
 * diverge.
 *
 * The repo has no `@testing-library/react` / `renderHook`, so the pure
 * `run*` helpers take their dependencies (translator, query client) injected
 * and `fetch` / `toast` are module-mocked.
 */

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const t = (key: string, params?: Record<string, string | number>) =>
  params?.name ? `${key}:${params.name}` : key;

function fakeQueryClient(): QueryClient {
  return {
    invalidateQueries: vi.fn().mockResolvedValue(undefined),
  } as unknown as QueryClient;
}

const medication = { id: "med-1", name: "Mounjaro" };

/** A fixed clock for the toast text; the app passes the reader's formatter. */
const clock = (at: Date) => at.toISOString().slice(11, 16);
const day = (at: Date) => at.toISOString().slice(0, 10);

/** A translator that keeps every parameter, for messages built of parts. */
const named = (key: string, params?: Record<string, string | number>) =>
  params ? `${key}${JSON.stringify(params)}` : key;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.info).mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("runRecordIntake — shared C1 failure toast + C2 Undo", () => {
  it("surfaces the failure toast and never the success toast on a non-ok POST", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, json: vi.fn() }),
    );
    const setIntakeLoading = vi.fn();
    const queryClient = fakeQueryClient();
    const onRecorded = vi.fn();

    await runRecordIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      t,
      queryClient,
      setIntakeLoading,
      undoIntake: vi.fn(),
      onRecorded,
    });

    // C1 — the failed POST surfaces the failure toast (with the med name),
    // and the success path never fires.
    expect(toast.error).toHaveBeenCalledWith(
      "medications.intakeToastFailed:Mounjaro",
    );
    expect(toast.success).not.toHaveBeenCalled();
    // No follow-up (no injection-site prompt) on a failed record.
    expect(onRecorded).not.toHaveBeenCalled();
    // The spinner is always cleared.
    expect(setIntakeLoading).toHaveBeenLastCalledWith(null);
  });

  it("surfaces the failure toast when the POST throws (network error)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const setIntakeLoading = vi.fn();

    await runRecordIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: true,
      t,
      queryClient: fakeQueryClient(),
      setIntakeLoading,
      undoIntake: vi.fn(),
    });

    expect(toast.error).toHaveBeenCalledWith(
      "medications.intakeToastFailed:Mounjaro",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(setIntakeLoading).toHaveBeenLastCalledWith(null);
  });

  it("shows a success toast carrying an Undo action whose onClick reverses the dose", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        json: vi.fn().mockResolvedValue({ data: { id: "evt-99" } }),
        // The apiFetch wrapper reads the envelope via `text()`.
        text: vi
          .fn()
          .mockResolvedValue(JSON.stringify({ data: { id: "evt-99" } })),
      }),
    );
    const undoIntake = vi.fn();
    const onRecorded = vi.fn();

    await runRecordIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      t,
      queryClient: fakeQueryClient(),
      setIntakeLoading: vi.fn(),
      undoIntake,
      onRecorded,
    });

    // C2 — the success toast carries an Undo action.
    expect(toast.success).toHaveBeenCalledTimes(1);
    const [message, opts] = vi.mocked(toast.success).mock.calls[0];
    expect(message).toBe("medications.intakeToastTaken:Mounjaro");
    const action = opts?.action as
      { label: string; onClick: (e: never) => void } | undefined;
    expect(action?.label).toBe("medications.dose.action.undo");

    // Firing the action calls undoIntake with the just-created event id.
    action?.onClick({} as never);
    expect(undoIntake).toHaveBeenCalledWith(
      "evt-99",
      expect.objectContaining({ skipped: false, slotAt: null }),
      undefined,
    );

    // The post-success follow-up receives the event id + skipped flag.
    expect(onRecorded).toHaveBeenCalledWith("evt-99", false);
  });

  it("forces the inactive dashboard snapshot to refetch so the due prompt clears without a reload", async () => {
    // The dashboard snapshot is unmounted while the user is on the medication
    // card/detail, so a default ("active") invalidation marks it stale but
    // never refetches it; on navigating back, refetchOnMount:false serves the
    // pre-write cache and the "due" prompt lingers until a hard reload.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        json: vi.fn().mockResolvedValue({ data: { id: "evt-1" } }),
        text: vi
          .fn()
          .mockResolvedValue(JSON.stringify({ data: { id: "evt-1" } })),
      }),
    );
    const queryClient = fakeQueryClient();

    await runRecordIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      t,
      queryClient,
      setIntakeLoading: vi.fn(),
      undoIntake: vi.fn(),
    });

    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.dashboardSnapshot(),
      refetchType: "inactive",
    });
  });

  it("forces the inactive Today digest to refetch so the dose-window item clears without a reload (v1.29.1)", async () => {
    // The Today hero's digest reads meds from the same server snapshot the
    // intake route hard-evicts, but it lives on the dashboard — unmounted while
    // the user is on the medication card. Without an explicit inactive refetch
    // the digest's "dose due" rail item lingered until a hard reload.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        json: vi.fn().mockResolvedValue({ data: { id: "evt-1" } }),
        text: vi
          .fn()
          .mockResolvedValue(JSON.stringify({ data: { id: "evt-1" } })),
      }),
    );
    const queryClient = fakeQueryClient();

    await runRecordIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      t,
      queryClient,
      setIntakeLoading: vi.fn(),
      undoIntake: vi.fn(),
    });

    expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: queryKeys.dailyDigest(),
      refetchType: "inactive",
    });
  });

  it("sends the displayed dose's scheduledFor on the POST so the server marks THAT slot (v1.12.3)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: vi.fn().mockResolvedValue({ data: { id: "evt-am" } }),
      text: vi
        .fn()
        .mockResolvedValue(JSON.stringify({ data: { id: "evt-am" } })),
    });
    vi.stubGlobal("fetch", fetchMock);

    // The morning (07:00) slot the card is showing — Berlin 07:00 = 05:00 UTC.
    const morningSlot = new Date("2026-06-05T05:00:00.000Z");

    await runRecordIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      slot: { at: morningSlot, binding: "slot" },
      t,
      queryClient: fakeQueryClient(),
      setIntakeLoading: vi.fn(),
      undoIntake: vi.fn(),
    });

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body).toEqual({
      skipped: false,
      scheduledFor: "2026-06-05T05:00:00.000Z",
    });
  });

  it("names the dose an early take counted for in its toast, not on the button", async () => {
    // The card reads a plain "Take" before the window opens; the context
    // comes after the tap: "taken, 16:00, for the 19:00 dose".
    const evening = "2026-06-05T19:00:00.000Z";
    const created = {
      id: "evt-pm",
      takenAt: "2026-06-05T16:00:00.000Z",
      scheduledFor: evening,
    };
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: vi.fn().mockResolvedValue({ data: created }),
      text: vi.fn().mockResolvedValue(JSON.stringify({ data: created })),
    });
    vi.stubGlobal("fetch", fetchMock);

    await runRecordIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      slot: { at: new Date(evening), binding: "pinned" },
      t: named,
      queryClient: fakeQueryClient(),
      setIntakeLoading: vi.fn(),
      undoIntake: vi.fn(),
    });

    const body = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    );
    expect(body).toEqual({ skipped: false, forceSlotInstant: evening });
    expect(vi.mocked(toast.success).mock.calls[0][0]).toBe(
      'medications.intakeToastTakenFor{"name":"Mounjaro","time":"16:00","slot":"19:00"}',
    );
  });

  it("targets the morning vs evening slot purely from the supplied scheduledFor, not the wall-clock", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: vi.fn().mockResolvedValue({ data: { id: "evt" } }),
      text: vi.fn().mockResolvedValue(JSON.stringify({ data: { id: "evt" } })),
    });
    vi.stubGlobal("fetch", fetchMock);

    const morningSlot = new Date("2026-06-05T05:00:00.000Z"); // 07:00 Berlin
    const eveningSlot = new Date("2026-06-05T17:00:00.000Z"); // 19:00 Berlin

    await runRecordIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      slot: { at: morningSlot, binding: "slot" },
      t,
      queryClient: fakeQueryClient(),
      setIntakeLoading: vi.fn(),
      undoIntake: vi.fn(),
    });
    await runRecordIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      slot: { at: eveningSlot, binding: "slot" },
      t,
      queryClient: fakeQueryClient(),
      setIntakeLoading: vi.fn(),
      undoIntake: vi.fn(),
    });

    const firstBody = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    );
    const secondBody = JSON.parse(
      (fetchMock.mock.calls[1][1] as RequestInit).body as string,
    );
    // Each call carries its OWN slot — marking one dose never targets the
    // other.
    expect(firstBody.scheduledFor).toBe("2026-06-05T05:00:00.000Z");
    expect(secondBody.scheduledFor).toBe("2026-06-05T17:00:00.000Z");
  });

  it("omits scheduledFor entirely on a PRN / unscheduled dose (null), preserving the server now-snap path", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: vi.fn().mockResolvedValue({ data: { id: "evt-prn" } }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await runRecordIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      slot: null,
      t,
      queryClient: fakeQueryClient(),
      setIntakeLoading: vi.fn(),
      undoIntake: vi.fn(),
    });

    const body = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    );
    expect(body).toEqual({ skipped: false });
    expect(body).not.toHaveProperty("scheduledFor");
  });

  it("omits the Undo action when the POST body carries no event id", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        json: vi.fn().mockResolvedValue({ data: {} }),
        text: vi.fn().mockResolvedValue(JSON.stringify({ data: {} })),
      }),
    );

    await runRecordIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      t,
      queryClient: fakeQueryClient(),
      setIntakeLoading: vi.fn(),
      undoIntake: vi.fn(),
    });

    const [, opts] = vi.mocked(toast.success).mock.calls[0];
    expect(opts).toBeUndefined();
  });
});

describe("runLogIntake — manual backdated intake from the Add choice", () => {
  it("posts a backdated takenAt against the medication's intake route and returns true", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: vi.fn(),
      text: vi.fn().mockResolvedValue(""),
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = fakeQueryClient();

    const ok = await runLogIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      takenAt: "2026-06-01T08:30:00.000Z",
      t,
      queryClient,
    });

    expect(ok).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/medications/med-1/intake");
    const body = JSON.parse((init as RequestInit).body as string);
    // Backdated instant is carried verbatim; no slot → no scheduledFor.
    expect(body).toEqual({
      skipped: false,
      takenAt: "2026-06-01T08:30:00.000Z",
    });
    expect(body).not.toHaveProperty("scheduledFor");
    // Started, not awaited (the case below).
    await vi.waitFor(() =>
      expect(queryClient.invalidateQueries).toHaveBeenCalled(),
    );
    expect(toast.success).toHaveBeenCalledWith(
      "medications.intakeToastTaken:Mounjaro",
    );
  });

  it("answers once the dose is stored, without waiting for the refetches", async () => {
    // The dialog closes on this answer; on a slow connection the reads it
    // refreshes can take seconds.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        json: vi.fn(),
        text: vi.fn().mockResolvedValue(""),
      }),
    );
    const queryClient = {
      invalidateQueries: vi.fn(() => new Promise(() => {})),
      getQueryCache: () => ({ findAll: () => [] }),
    } as unknown as QueryClient;

    await expect(
      runLogIntake({
        formatTime: clock,
        formatDay: day,
        medication,
        skipped: false,
        takenAt: "2026-06-01T08:30:00.000Z",
        t,
        queryClient,
      }),
    ).resolves.toBe(true);
    expect(toast.success).toHaveBeenCalledWith(
      "medications.intakeToastTaken:Mounjaro",
    );
  });

  it("threads scheduledFor (the chosen slot) so the write routes through the canonical slot upsert", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: vi.fn(),
      text: vi.fn().mockResolvedValue(""),
    });
    vi.stubGlobal("fetch", fetchMock);

    await runLogIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      takenAt: "2026-06-01T05:10:00.000Z",
      scheduledFor: "2026-06-01T05:00:00.000Z",
      t,
      queryClient: fakeQueryClient(),
    });

    const body = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    );
    expect(body).toEqual({
      skipped: false,
      takenAt: "2026-06-01T05:10:00.000Z",
      scheduledFor: "2026-06-01T05:00:00.000Z",
    });
  });

  it("omits takenAt on a skipped log and shows the skipped toast", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers(),
      json: vi.fn(),
      text: vi.fn().mockResolvedValue(""),
    });
    vi.stubGlobal("fetch", fetchMock);

    await runLogIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: true,
      takenAt: "2026-06-01T08:30:00.000Z",
      t,
      queryClient: fakeQueryClient(),
    });

    const body = JSON.parse(
      (fetchMock.mock.calls[0][1] as RequestInit).body as string,
    );
    expect(body).toEqual({ skipped: true });
    expect(body).not.toHaveProperty("takenAt");
    expect(toast.success).toHaveBeenCalledWith(
      "medications.intakeToastSkipped:Mounjaro",
    );
  });

  it("surfaces the failure toast and returns false on a non-ok POST", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, json: vi.fn() }),
    );
    const queryClient = fakeQueryClient();

    const ok = await runLogIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      takenAt: "2026-06-01T08:30:00.000Z",
      t,
      queryClient,
    });

    expect(ok).toBe(false);
    expect(toast.error).toHaveBeenCalledWith(
      "medications.intakeToastFailed:Mounjaro",
    );
    expect(toast.success).not.toHaveBeenCalled();
    expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
  });
});

describe("runUndoIntake — shared soft-delete", () => {
  it("reverts via DELETE and confirms on success", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers(),
      text: vi.fn().mockResolvedValue(""),
    });
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = fakeQueryClient();

    await runUndoIntake({
      medication,
      eventId: "evt-1",
      dose: {
        slotAt: "2026-11-20T09:00:00.000Z",
        takenAt: "2026-11-20T08:00:00.000Z",
        skipped: false,
      },
      formatTime: clock,
      t: named,
      queryClient,
    });

    // Method + path are the contract; the shared fetch wrapper may attach
    // transport details (e.g. an abort signal) the undo path doesn't own.
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/medications/med-1/intake/evt-1",
      expect.objectContaining({ method: "DELETE" }),
    );
    // The toast names the dose by its slot and its take time.
    expect(toast.success).toHaveBeenCalledWith(
      named("medications.dose.removed", {
        dose: named("medications.dose.which.slotTaken", {
          slot: "09:00",
          taken: "08:00",
        }),
      }),
    );
    expect(queryClient.invalidateQueries).toHaveBeenCalled();
  });

  it("surfaces the undo-failure toast on a non-ok DELETE", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));

    await runUndoIntake({
      medication,
      eventId: "evt-1",
      dose: { slotAt: null, takenAt: null, skipped: false },
      formatTime: clock,
      t,
      queryClient: fakeQueryClient(),
    });

    expect(toast.error).toHaveBeenCalledWith("medications.intakeUndoFailed");
    expect(toast.success).not.toHaveBeenCalled();
  });
});

/**
 * v1.36.x — the one decision every intake surface shares.
 *
 * Three surfaces record a dose and all three showed the same success toast:
 * the cards, the log-intake dialog, and the dose-history ledger. Two of them
 * learned to name the record and drop Undo inside somebody else's; the ledger
 * built its own copy of the ternary and learned neither, so a delegate met a
 * dead Undo on every dose they marked. This is the copy that is left.
 *
 * Whole objects rather than field probes: when one person's record is being
 * separated from another's, a failure should print what would have been shown
 * rather than `false !== true`.
 *
 * Mutation check, run: making `intakeToastOptions` ignore `recordName` → the
 * two shared-record legs go red, printing the Undo action they returned.
 */
describe("intakeToastOptions — the shared toast decision", () => {
  const onUndo = vi.fn();

  it("carries an Undo in the caller's own record", () => {
    expect(
      intakeToastOptions({ recordName: null, eventId: "evt-1", t, onUndo }),
    ).toEqual({
      action: {
        label: "medications.dose.action.undo",
        onClick: expect.any(Function),
      },
    });
  });

  it("names the record and offers no Undo inside somebody else's", () => {
    expect(
      intakeToastOptions({
        recordName: "Margarethe",
        eventId: "evt-1",
        t,
        onUndo,
      }),
    ).toEqual({ description: "recordSharing.toast.savedTo:Margarethe" });
  });

  it("still names the record when the write returned no event id", () => {
    // The two arms are not alternatives: the receipt is owed either way, and
    // an absent event id must not fall through to a bare "Saved".
    expect(
      intakeToastOptions({
        recordName: "Margarethe",
        eventId: undefined,
        t,
        onUndo,
      }),
    ).toEqual({ description: "recordSharing.toast.savedTo:Margarethe" });
  });

  it("carries nothing when there is neither a record to name nor an undo", () => {
    expect(
      intakeToastOptions({ recordName: null, eventId: undefined, t, onUndo }),
    ).toBeUndefined();
    expect(
      intakeToastOptions({ recordName: null, eventId: "evt-1", t }),
    ).toBeUndefined();
  });
});

describe("a dose that is already recorded", () => {
  const TAKEN = "2026-06-05T08:02:00.000Z";
  const SLOT = "2026-06-05T08:00:00.000Z";

  function answers(over: Record<string, unknown> = {}) {
    const data = {
      id: "evt-1",
      alreadyTaken: true,
      takenAt: TAKEN,
      slotInstant: SLOT,
      ...over,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        headers: new Headers(),
        text: vi.fn().mockResolvedValue(JSON.stringify({ data })),
      }),
    );
  }

  const tap = (
    skipped = false,
    control?: "medications.detail.verlauf.backfill",
  ) =>
    runRecordIntake({
      control,
      formatTime: clock,
      formatDay: day,
      medication,
      skipped,
      t: named,
      queryClient: fakeQueryClient(),
      setIntakeLoading: vi.fn(),
      undoIntake: vi.fn(),
    });

  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-06-05T09:00:00.000Z"),
    });
    return () => vi.useRealTimers();
  });

  it("names the recorded time and the extra dose on a card tap", async () => {
    answers();
    await tap();
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(
      'medications.alreadyRecorded.taken{"name":"Mounjaro","when":"08:02"}',
      expect.objectContaining({
        description:
          'medications.alreadyRecorded.extraHint{"form":"medications.intakeForm.title"}',
      }),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("names the day of a take on another one, from the form too", async () => {
    answers({ takenAt: "2026-06-04T21:00:00.000Z" });
    await runLogIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      takenAt: TAKEN,
      t: named,
      queryClient: fakeQueryClient(),
    });
    expect(vi.mocked(toast.info).mock.calls[0][0]).toEqual(
      expect.stringMatching(
        /alreadyRecorded\.taken.*timeOnDay.*21:00.*2026-06-04/,
      ),
    );
  });

  it("names the control of the page it was tapped on", async () => {
    const control = "medications.detail.verlauf.backfill" as const;
    answers();
    await tap(false, control);
    await runLogIntake({
      formatTime: clock,
      formatDay: day,
      medication,
      skipped: false,
      takenAt: TAKEN,
      t: named,
      queryClient: fakeQueryClient(),
      control,
    });
    expect(toast.info).toHaveBeenCalledTimes(2);
    for (const [, options] of vi.mocked(toast.info).mock.calls) {
      expect(options?.description).toContain(`{"form":"${control}"}`);
    }
  });

  it("keeps the wording without a time when the answer has none", async () => {
    answers({ takenAt: null });
    await tap();
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(
      'medications.intakeAlreadyTaken{"name":"Mounjaro"}',
      undefined,
    );
  });

  it("offers no extra dose for a skip or without a plan", async () => {
    answers();
    await tap(true);
    answers({ slotInstant: null });
    await tap();
    for (const [message, options] of vi.mocked(toast.info).mock.calls) {
      expect(message).toContain("alreadyRecorded.taken");
      expect(options).toBeUndefined();
    }
    expect(toast.info).toHaveBeenCalledTimes(2);
  });
});
