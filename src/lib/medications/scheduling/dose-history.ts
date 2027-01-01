/**
 * v1.15.18 — traceable dose-history reconstruction (spec B).
 *
 * Builds a complete, attributable ledger for a medication's day(s): every
 * expected slot with a status, plus every off-schedule intake tagged ad-hoc.
 * It is the read-model behind the medication history view + the card's
 * last/next dose, and it converges forward over legacy mis-snapped rows
 * because it attributes a TAKEN intake by its real `takenAt`, not the stored
 * `scheduledFor` the old write path may have snapped to a slot.
 *
 * Attribution rules:
 *   - skipped / auto-missed / pending rows (no `takenAt`) bind to the slot
 *     whose anchor equals their `scheduledFor` (±epsilon): these were written
 *     against a slot deliberately, so they annotate that slot. A pending row
 *     (neither skipped nor auto-missed) is status-derived by time — missed
 *     only past the slot's miss cutoff, upcoming until then — and a pending
 *     row matching no band at all is dropped (server-minted placeholder for
 *     a slot outside the queried window, not a user action);
 *   - a TAKEN intake is attributed by `attributeIntakeToSlot(takenAt, bands)`;
 *     inside a band → that slot (on-time / late), outside every band → ad-hoc;
 *   - a TAKEN intake the user PINNED onto a slot (`pinned`, v1.15.20 —
 *     `attributionSource = USER_PIN`) binds by its `scheduledFor` anchor like
 *     a skip, NOT by takenAt-band membership, so a pin outside the late tail
 *     never degrades back to ad-hoc. Status is `taken_late` unless the
 *     takenAt sits where the take would read on time on its own (the
 *     on-time band plus its bounded early grace) — a pin never changes the
 *     timing;
 *   - a RELEASED pin (v1.16.0 — "Zuordnung lösen" persists `USER_PIN` with
 *     `scheduledFor === takenAt`) is a deliberately ad-hoc take: it never
 *     anchor-binds (not even when its instant sits within epsilon of a slot
 *     anchor) and surfaces as an ad-hoc row carrying `pinned`, never as
 *     `taken_late`;
 *   - each slot is claimed by at most one intake (first/best wins); extra
 *     intakes near a filled slot fall through to ad-hoc;
 *   - a slot anchored before `expectedFrom` (the medication's creation) was
 *     never expected: it appears only when a recorded row claims it (#1028).
 *     See `expectedFrom` below for why the boundary is the creation and
 *     which pre-creation rows count as recorded.
 *
 * Pure / synchronous / instant-based — the caller mints the bands DST-correctly
 * via `localHmAsUtc` and supplies the per-dose window.
 */
import {
  attributeIntakeToSlot,
  type SlotBand,
} from "@/lib/medications/scheduling/attribution";

/** The minimal intake shape the ledger reads. */
export interface HistoryIntake {
  id?: string;
  /** Stored slot anchor (may be a legacy mis-snapped instant for takes). */
  scheduledFor: Date;
  /** Real intake time, or null for skipped / pending / auto-missed rows. */
  takenAt: Date | null;
  skipped: boolean;
  /** Cron-marked forgotten dose (counts as missed, not skipped). */
  autoMissed?: boolean;
  /**
   * v1.15.20 — `attributionSource === "USER_PIN"`: the user fixed this
   * row's attribution by hand. Pinned onto a slot (`scheduledFor` is the
   * slot anchor): binds by anchor, not by takenAt band. Released
   * (v1.16.0, `scheduledFor === takenAt`): deliberately ad-hoc, never
   * anchor-binds. Optional so legacy callers / fixtures default to AUTO.
   */
  pinned?: boolean;
  /**
   * v1.16.4 — per-intake dose override the user recorded at log time.
   * Optional free text; absent / null = the medication's configured dose
   * applies. Pure pass-through for the read ledger (no status impact).
   */
  doseTaken?: string | null;
  /**
   * v1.32.8 (iOS #64) — write provenance of the stored intake row: `WEB`
   * (browser cookie), `API` (Bearer / native app), `REMINDER` (the Telegram
   * worker), `IMPORT` (CSV importer), `APPLE_HEALTH` (the HealthKit dose-event
   * mirror). Pure pass-through for the read ledger (no status impact); lets a
   * client label how each dose was recorded. Optional so legacy callers /
   * fixtures omit it.
   */
  source?: "WEB" | "API" | "REMINDER" | "IMPORT" | "APPLE_HEALTH";
  /**
   * v1.42.2 — recorded by the auto-take pass (`autoMarkTaken`), not the
   * person. Pure pass-through for the read ledger: it counts as taken.
   */
  autoRecorded?: boolean;
}

export type DoseHistoryStatus =
  "taken_on_time" | "taken_late" | "skipped" | "missed" | "upcoming" | "ad_hoc";

/**
 * v1.15.20 — the due-context an ad-hoc row carries: the nearest scheduled
 * slot the take COULD belong to, so the UI can show "fällig gewesen: …" and
 * offer "diesem Slot zuordnen" when the slot is still unserved.
 */
export interface NearestSlotContext {
  /** The slot's canonical anchor instant. */
  at: Date;
  /** The slot's "HH:mm" label. */
  timeOfDay: string;
  /**
   * True when the slot cannot be offered for pinning: it is already served
   * by another intake (take / skip), OR the take falls outside the slot's
   * suggestion window (the context is then informational only — "fällig
   * gewesen" renders, the pin action does not).
   */
  filled: boolean;
}

export interface DoseHistoryRow {
  /** A scheduled slot, or a standalone off-schedule intake. */
  kind: "slot" | "ad_hoc";
  /** The slot anchor instant, or the ad-hoc take's own time. */
  at: Date;
  /** The slot's "HH:mm" label, or null for an ad-hoc row. */
  timeOfDay: string | null;
  status: DoseHistoryStatus;
  /** The intake attributed to this row, if any. */
  intake: HistoryIntake | null;
  /**
   * v1.15.20 — true when this slot row is served by a USER_PIN intake (a
   * deliberate "diesem Slot zuordnen" decision). The UI badges it
   * "zugeordnet" and offers "Zuordnung lösen". v1.16.0 — also true on an
   * `ad_hoc` row whose intake is USER_PIN (a released / deliberately
   * ad-hoc take); the UI shows NO badge there (the row is not slot-bound),
   * it only marks the binding as user-fixed.
   */
  pinned?: boolean;
  /**
   * v1.15.20 — for an ad-hoc TAKE only: the nearest scheduled slot in the
   * window (preferring an unserved slot whose suggestion band contains the
   * take). Absent when the medication has no expected slots in the window
   * or the row is an orphaned skip.
   */
  nearestSlot?: NearestSlotContext;
  /**
   * The slot's band (a `slot` row only): its on-time window, early grace and
   * miss cutoff, so `dose-state/resolve.ts` can tell due from overdue from
   * missed without re-deriving the windows. Not serialised by the routes.
   */
  band?: SlotBand;
}

/**
 * How far before a medication's creation the today projector's placeholders
 * can sit: it mints the creation's local day only, which starts less than a
 * day before the creation.
 */
const PLACEHOLDER_REACH_MS = 24 * 60 * 60 * 1000;

/** Sub-minute slop for binding an anchored (skip/pending) row to its slot. */
export const ANCHOR_EPSILON_MS = 60_000;

/**
 * Reconstruct the dose-history ledger for the slots described by `bands` and
 * the supplied intakes. Returns rows in chronological order.
 */
export function reconstructDoseHistory(
  bands: SlotBand[],
  intakes: HistoryIntake[],
  now: Date,
  /**
   * The instant from which slots are expected: the medication's creation.
   * `null` treats every band as expected (a pure-math fixture).
   *
   * Before it, a slot appears only when a recorded row claims it. Rows get
   * there three ways: a dose logged for earlier on the creation day, history
   * imported from another app, and history restored from a backup. The
   * boundary is chosen so that nothing is invented and nothing recorded is
   * hidden:
   *
   *   - An earlier boundary (the first recorded row, or the course start
   *     date) would read every slot between it and the creation that no row
   *     names as missed. Nothing supports that reading: an import carries
   *     takes and skips only (reminder and "no dose information" rows are
   *     dropped on the way in), a partial or single back-dated entry names a
   *     few days, and a course start says when the person began, not that
   *     the unlogged days were missed. Those misses would be invented.
   *   - With the creation as the boundary, every recorded take (by its
   *     window or its pin) and skip still claims its slot, and a recorded
   *     miss does too: an auto-miss anchored more than a day before the
   *     creation came in with the history (a restore), and it keeps its
   *     slot as missed.
   *   - The rows that record nothing are dropped: a pending row, and an
   *     auto-miss within the day before the creation. The today projector
   *     mints a placeholder for every slot of the creation day, and a
   *     placeholder anchored before the creation is the only pre-creation
   *     auto-miss the server itself can have produced; the day's start is
   *     less than 24 hours before the creation, which bounds them.
   */
  expectedFrom: Date | null,
  /** See {@link claimSlotsOfTakes}. */
  slotsOfTakes: ReadonlyMap<SlotBand, number> = new Map(),
  /** Skips of a plan that has no slot in `bands` for them. */
  skipsElsewhere: ReadonlySet<number> = new Set(),
  /**
   * A take stored on a slot stays there, also one from after its window.
   * Beside a plan counted from the last dose the windows overlap: its take
   * has one of a day either way, and drew the morning's dose off its slot.
   */
  storedSlotFirst = false,
): DoseHistoryRow[] {
  const expectedFromMs = expectedFrom?.getTime() ?? -Infinity;
  const beforeExpected = (at: Date): boolean => at.getTime() < expectedFromMs;
  // A pre-creation row that records nothing: pending, or an auto-miss inside
  // the creation day's placeholder reach (see `expectedFrom`).
  const recordsNothing = (i: HistoryIntake): boolean => {
    if (i.skipped || !beforeExpected(i.scheduledFor)) return false;
    if (!i.autoMissed) return true;
    return i.scheduledFor.getTime() >= expectedFromMs - PLACEHOLDER_REACH_MS;
  };
  // Per-band claim: the intake attributed to it + the resolved status.
  const claim: SlotClaims = new Map();
  const adHoc: HistoryIntake[] = [];
  // Rows without a take on a slot's second pass: a take goes before them.
  const onSecondPass: Array<{ band: SlotBand; intake: HistoryIntake }> = [];

  // Partition: anchored rows (skip / auto-missed / pending — no takenAt) bind
  // by scheduledFor; PINNED takes (v1.15.20) also bind by scheduledFor (the
  // pin IS the binding decision); unpinned taken rows attribute by real
  // takenAt band membership. Process anchored first so a deliberate
  // skip/miss owns its slot before a stray take could, then pins (a
  // deliberate decision beats band proximity), then band-attributed takes.
  const anchored = intakes.filter((i) => i.takenAt === null);
  const ownSlot = claimSlotsOfTakes(slotsOfTakes, intakes, claim);
  const open = intakes.filter((i) => i.takenAt !== null && !ownSlot.has(i));
  const pinnedTaken = open.filter((i) => i.pinned);
  const taken = open.filter((i) => !i.pinned);

  for (const i of anchored) {
    // A pre-creation placeholder records nothing: drop it whether or not
    // its slot was minted.
    if (recordsNothing(i)) continue;
    const band = nearestAnchorBand(i.scheduledFor, bands);
    if (band && goesAfterTakes(i, band)) {
      onSecondPass.push({ band, intake: i });
      continue;
    }
    if (band && !claim.has(band)) {
      // Status is time-aware for a pending row: the projector / reminder
      // worker mint pending rows for every slot of the day up front, so a
      // pending row on a slot whose miss cutoff hasn't passed is still
      // takeable — it reads upcoming, not missed (mirrors the unfilled-slot
      // branch below). A skip stays a skip; a cron-marked auto-miss stays
      // missed regardless of the clock.
      const status: DoseHistoryStatus = i.skipped
        ? "skipped"
        : i.autoMissed || now.getTime() > band.overdueEnd.getTime()
          ? "missed"
          : "upcoming";
      claim.set(band, { intake: i, status });
    } else if (i.skipped || i.autoMissed) {
      // A deliberate skip / cron-marked miss with no matching slot (legacy
      // off-grid) — surface it so nothing silently vanishes; tag it ad-hoc.
      adHoc.push(i);
    }
    // A pending row with no matching band is dropped: it is a server-minted
    // placeholder (no user action) for a slot outside the queried band
    // window — e.g. today's evening slot when the caller asked `to = now`.
    // The band set is the source of truth for which slots exist in the
    // window; emitting the placeholder would fabricate a phantom ad-hoc row.
  }

  // v1.15.20 — pinned takes bind by their stored slot anchor, NOT by
  // takenAt-band membership: the whole point of a pin is that the take sits
  // outside (or past the tail of) the band it belongs to. Status never
  // flatters: taken_late, unless the takenAt sits where band attribution
  // would read it on time anyway, the early grace included, so the same
  // take reads the same pinned or not. A pin whose slot is gone (schedule
  // changed) or already claimed falls through to ad-hoc so nothing vanishes.
  for (const i of pinnedTaken) {
    // v1.16.0 — a released pin ("Zuordnung lösen") persists USER_PIN with
    // `scheduledFor === takenAt`: the user fixed the attribution as
    // deliberately ad-hoc. Route it straight to ad-hoc — anchor-binding it
    // (its instant can sit within epsilon of a slot anchor) would re-attach
    // the very binding the user released and mislabel the row taken_late.
    if (i.scheduledFor.getTime() === (i.takenAt as Date).getTime()) {
      adHoc.push(i);
      continue;
    }
    const band = nearestAnchorBand(i.scheduledFor, bands);
    if (band && !claim.has(band)) {
      const t = (i.takenAt as Date).getTime();
      const onTime =
        t >= (band.earlyStart ?? band.onTimeStart).getTime() &&
        t <= band.onTimeEnd.getTime();
      claim.set(band, {
        intake: i,
        status: onTime ? "taken_on_time" : "taken_late",
        pinned: true,
      });
    } else {
      adHoc.push(i);
    }
  }

  const others = storedSlotFirst
    ? bands.filter((band) => !slotsOfTakes.has(band))
    : bands;
  for (const { i, matched } of takesByFit(taken, others, storedSlotFirst)) {
    if (matched && !claim.has(matched.band)) {
      claim.set(matched.band, {
        intake: i,
        status: matched.status === "on_time" ? "taken_on_time" : "taken_late",
      });
    } else {
      adHoc.push(i);
    }
  }

  claimFromSecondPass(onSecondPass, claim, now);
  const unplaced = adHoc.filter(
    (i) =>
      skipsElsewhere.has(i.scheduledFor.getTime()) ||
      !claimSlotOfSkip(i, others, claim),
  );

  // A slot before the medication existed stays absent unless a recorded
  // dose claimed it above.
  const visibleBands = bands.filter(
    (band) => claim.has(band) || !beforeExpected(band.at),
  );

  const rows: DoseHistoryRow[] = visibleBands.map((band) => {
    const c = claim.get(band);
    if (c) {
      return {
        kind: "slot",
        at: band.at,
        timeOfDay: band.timeOfDay,
        status: c.status,
        intake: c.intake,
        ...(c.pinned && { pinned: true }),
        band,
      };
    }
    // Unfilled slot: missed only past the miss cutoff (the late tail's end);
    // until then the dose is still takeable and reads upcoming.
    const status: DoseHistoryStatus =
      now.getTime() > band.overdueEnd.getTime() ? "missed" : "upcoming";
    return {
      kind: "slot",
      at: band.at,
      timeOfDay: band.timeOfDay,
      status,
      intake: null,
      band,
    };
  });

  for (const i of unplaced) {
    rows.push(adHocRow(i, visibleBands, (band) => claim.has(band)));
  }

  rows.sort((a, b) => a.at.getTime() - b.at.getTime());
  return rows;
}

/** The intake each slot is attributed to, with the status it resolves to. */
type SlotClaims = Map<
  SlotBand,
  { intake: HistoryIntake; status: DoseHistoryStatus; pinned?: boolean }
>;

/**
 * The best fit claims a slot first, whatever order the rows came in: a take
 * stored ON its slot before one stored on its own instant (an extra dose),
 * then on-time before late, then the nearer take. The caller's order let an
 * extra dose logged half an hour after the slot push the slot's own dose
 * out as the off-schedule one.
 */
function takesByFit(
  taken: readonly HistoryIntake[],
  bands: SlotBand[],
  storedSlotFirst: boolean,
) {
  const ranked = taken.map((i) => {
    const takenAt = i.takenAt as Date;
    const byTime = attributeIntakeToSlot(takenAt, bands);
    const own = nearestAnchorBand(i.scheduledFor, bands);
    // No other slot draws a take off its own: after a change of the plan the
    // new one's first slot did, and the dose just taken was asked for again.
    // Recorded after its window and in no other, it stays an extra one.
    const isHeld = storedSlotFirst || byTime || (own && takenAt < own.at);
    const matched =
      own && isHeld
        ? {
            band: own,
            status: attributeIntakeToSlot(takenAt, [own])?.status ?? "late",
          }
        : byTime;
    if (!matched) return { i, matched, key: [2, 0, 0] as const };
    const storedOnSlot =
      anchorDistance(i.scheduledFor, matched.band) <= ANCHOR_EPSILON_MS;
    return {
      i,
      matched,
      key: [
        storedOnSlot ? 0 : 1,
        matched.status === "on_time" ? 0 : 1,
        Math.abs((i.takenAt as Date).getTime() - matched.band.at.getTime()),
      ] as const,
    };
  });
  ranked.sort(
    (a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2],
  );
  return ranked;
}

/**
 * The slots a plan counted from the last dose has because a dose was taken
 * then: that take answers its slot however it was stored. An extra dose or
 * one pinned to the open slot bound nowhere, and the dose just taken came
 * back as due at the minute it was taken. Each slot comes with the instant
 * of its take. Returns the takes placed.
 */
function claimSlotsOfTakes(
  slotsOfTakes: ReadonlyMap<SlotBand, number>,
  intakes: readonly HistoryIntake[],
  claim: SlotClaims,
): Set<HistoryIntake> {
  const placed = new Set<HistoryIntake>();
  for (const [band, at] of slotsOfTakes) {
    const own = intakes.find(
      (i) => i.takenAt?.getTime() === at && !placed.has(i),
    );
    if (!own) continue;
    placed.add(own);
    claim.set(band, { intake: own, status: "taken_on_time" });
  }
  return placed;
}

/**
 * Whether a take of the slot goes before a row without one. A placeholder
 * records nothing: an imported dose answered its slot only until the list was
 * opened, which mints one, and again after the night, which removes it.
 */
const goesAfterTakes = (i: HistoryIntake, band: SlotBand): boolean =>
  (!i.skipped && !i.autoMissed) || isOnSecondPass(i.scheduledFor, band);

/**
 * Rows an earlier version filed on the second pass of a repeated clock time,
 * an hour late and often beside a take already recorded. A skip answers a
 * slot nobody answered, an open row a slot without any row; otherwise the row
 * stays stored and off the ledger.
 */
function claimFromSecondPass(
  onSecondPass: Array<{ band: SlotBand; intake: HistoryIntake }>,
  claim: SlotClaims,
  now: Date,
): void {
  const skipsFirst = [...onSecondPass].sort(
    (a, b) => Number(b.intake.skipped) - Number(a.intake.skipped),
  );
  for (const { band, intake } of skipsFirst) {
    const held = claim.get(band)?.status;
    if (intake.skipped && (!held || held === "missed" || held === "upcoming")) {
      claim.set(band, { intake, status: "skipped" });
    } else if (!held) {
      const missed =
        intake.autoMissed || now.getTime() > band.overdueEnd.getTime();
      claim.set(band, { intake, status: missed ? "missed" : "upcoming" });
    }
  }
}

/**
 * The slot a skip is for: the one at its minute, else the nearest whose window
 * it lies in, answered or not. Asked for a free one, a skip beside a dose
 * already taken moved on to a missed one and hid it.
 */
export function slotOfSkip(at: Date, bands: SlotBand[]): SlotBand | null {
  return (
    nearestAnchorBand(at, bands) ??
    attributeIntakeToSlot(at, bands)?.band ??
    null
  );
}

/**
 * A skip logged beside the slot's own minute answers that slot when nothing
 * else did; the slot read as missed next to the skip. Else it stays a row of
 * its own.
 */
function claimSlotOfSkip(
  i: HistoryIntake,
  bands: SlotBand[],
  claim: SlotClaims,
): boolean {
  if (!i.skipped || i.takenAt) return false;
  const own = slotOfSkip(i.scheduledFor, bands);
  // Two plans due at one minute: the one not answered yet.
  const band = bands.find(
    (b) => b.at.getTime() === own?.at.getTime() && !claim.has(b),
  );
  if (!band) return false;
  claim.set(band, { intake: i, status: "skipped" });
  return true;
}

/** The row of an intake no slot took. */
function adHocRow(
  i: HistoryIntake,
  visibleBands: SlotBand[],
  isFilled: (band: SlotBand) => boolean,
): DoseHistoryRow {
  // v1.15.20 — an ad-hoc TAKE carries its due-context: the nearest slot it
  // could belong to, so the UI can show when the dose would have been due
  // and offer "diesem Slot zuordnen" when that slot is still unserved.
  // Orphaned skips (no takenAt) carry no take to attribute, so no context.
  const nearestSlot =
    i.takenAt !== null
      ? suggestNearestSlot(i.takenAt, visibleBands, isFilled)
      : null;
  return {
    kind: "ad_hoc",
    at: i.takenAt ?? i.scheduledFor,
    timeOfDay: null,
    status: "ad_hoc",
    intake: i,
    // v1.16.0 — a USER_PIN intake surfacing ad-hoc (released, or its
    // pinned slot vanished / was claimed) keeps the user-fixed marker.
    ...(i.pinned && { pinned: true }),
    ...(nearestSlot && { nearestSlot }),
  };
}

/**
 * Offers the open dose of a plan counted from the last one for an extra take
 * since that plan's last one, however early. It stands on no row, so an early
 * injection recorded without its dose could not be given to it in the history.
 */
export function offerOpenDoses(
  rows: readonly DoseHistoryRow[],
  open: readonly SlotBand[],
  /** The take the plan of a dose is counted from, also outside `rows`. */
  countedFrom: (scheduleId: string) => Date | null,
): DoseHistoryRow[] {
  const lastTakeOf = (band: SlotBand) =>
    +(countedFrom(band.scheduleId ?? "") ?? 0);
  return rows.map((row) => {
    const takenAt = row.kind === "ad_hoc" ? row.intake?.takenAt : null;
    if (!takenAt || row.nearestSlot?.filled === false) return row;
    const off = (band: SlotBand) => Math.abs(+band.at - +takenAt);
    const [band] = open
      .filter((b) => +takenAt > lastTakeOf(b) && takenAt <= b.overdueEnd)
      .sort((a, b) => off(a) - off(b));
    if (!band) return row;
    const { at, timeOfDay } = band;
    return { ...row, nearestSlot: { at, timeOfDay, filled: false } };
  });
}

/**
 * v1.15.20 — the slot an ad-hoc take most plausibly belongs to.
 *
 * Preference order:
 *   1. an UNSERVED slot whose suggestion band contains the take — the band is
 *      the slot's capture zone (`onTimeStart`‥`overdueEnd`) extended past the
 *      tail by 50 % of the tail's length, capped at the next slot's
 *      `onTimeStart` so two adjacent slots' suggestion zones stay disjoint.
 *      Nearest anchor wins among multiple matches;
 *   2. otherwise the nearest slot anchor overall (served or not) — the UI
 *      still shows the "fällig gewesen" context, it just can't offer the pin.
 *
 * Pure; `isFilled` reports whether a band is already claimed by an intake.
 */
export function suggestNearestSlot(
  takenAt: Date,
  bands: SlotBand[],
  isFilled: (band: SlotBand) => boolean,
): NearestSlotContext | null {
  if (bands.length === 0) return null;
  const t = takenAt.getTime();
  const sorted = [...bands].sort((a, b) => a.at.getTime() - b.at.getTime());

  let bestSuggest: { band: SlotBand; dist: number } | null = null;
  let bestAny: { band: SlotBand; dist: number } | null = null;

  for (let i = 0; i < sorted.length; i++) {
    const band = sorted[i];
    const dist = Math.abs(t - band.at.getTime());
    if (bestAny === null || dist < bestAny.dist) {
      bestAny = { band, dist };
    }

    if (isFilled(band)) continue;
    // Suggestion zone: the capture band plus half the late tail again,
    // capped at the following slot's on-time start (disjointness mirrors
    // `buildSlotBands`' overdue cap).
    const tailMs = band.overdueEnd.getTime() - band.onTimeEnd.getTime();
    let suggestEnd = band.overdueEnd.getTime() + tailMs * 0.5;
    const next = sorted[i + 1];
    if (next) suggestEnd = Math.min(suggestEnd, next.onTimeStart.getTime());
    if (t >= band.onTimeStart.getTime() && t <= suggestEnd) {
      if (bestSuggest === null || dist < bestSuggest.dist) {
        bestSuggest = { band, dist };
      }
    }
  }

  // The nearest-anchor fallback only makes sense as due-context when the
  // anchor sits within one cadence step of the take. A take recorded before
  // the schedule's first minted slot (e.g. history predating startsOn) would
  // otherwise pair with a slot days or weeks away and the history row would
  // read "due 09:00 (-1904 h)" — meaningless. Cap the fallback at the band's
  // own capture reach plus one inter-slot gap; beyond that, no due-context.
  if (bestAny && bestSuggest === null) {
    const b = bestAny.band;
    const reach = b.overdueEnd.getTime() - b.onTimeStart.getTime();
    const idx = sorted.indexOf(b);
    const gapMs =
      sorted.length > 1
        ? Math.abs(
            (sorted[Math.min(idx + 1, sorted.length - 1)].at.getTime() ||
              b.at.getTime()) -
              (sorted[Math.max(idx - 1, 0)].at.getTime() || b.at.getTime()),
          ) /
          Math.max(
            1,
            Math.min(idx + 1, sorted.length - 1) - Math.max(idx - 1, 0),
          )
        : reach;
    if (bestAny.dist > reach + gapMs) return null;
  }

  const pick = bestSuggest ?? bestAny;
  if (!pick) return null;
  return {
    at: pick.band.at,
    timeOfDay: pick.band.timeOfDay,
    // `filled` gates the pin offer. Only a preference-1 pick (an UNSERVED
    // slot whose suggestion window contains the take) is pinnable; the
    // nearest-anchor fallback is due-context only, so it reads filled even
    // when the slot itself is unserved — the pin never reaches across the
    // suggestion cap.
    filled: pick !== bestSuggest,
  };
}

/** How far `instant` is from the slot's clock time, either pass of it. */
function anchorDistance(instant: Date, band: SlotBand): number {
  const t = instant.getTime();
  const first = Math.abs(band.at.getTime() - t);
  if (!band.secondPass) return first;
  return Math.min(first, Math.abs(band.secondPass.getTime() - t));
}

function isOnSecondPass(instant: Date, band: SlotBand): boolean {
  return Math.abs(band.at.getTime() - instant.getTime()) > ANCHOR_EPSILON_MS;
}

/** The band whose anchor is within epsilon of `instant`, nearest wins. */
export function nearestAnchorBand(
  instant: Date,
  bands: SlotBand[],
): SlotBand | null {
  let best: SlotBand | null = null;
  let bestDist = Infinity;
  for (const band of bands) {
    const dist = anchorDistance(instant, band);
    if (dist <= ANCHOR_EPSILON_MS && dist < bestDist) {
      bestDist = dist;
      best = band;
    }
  }
  return best;
}
