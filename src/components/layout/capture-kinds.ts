import {
  holdsOwnerRights,
  type RecordCapabilities,
} from "@/hooks/use-record-capabilities";
import { PAGES, WORKOUTS_HREF } from "@/lib/links/pages";
import { isSurfaceVisible, type SurfaceModuleMap } from "@/lib/modules/surface";
import type { ShareDomain } from "@/lib/sharing/scope";

/**
 * Which kinds of entry the "Log" action offers. Apart from the picker itself
 * (`capture-picker.tsx`) so the shell can decide whether to show its button
 * without loading the chooser, its sheets and the measurement type list.
 */

export type CaptureKind =
  | "measurement"
  | "medication"
  | "mood"
  | "symptom"
  | "seizure"
  | "workout"
  | "lifeEvent";

/**
 * The section each capture surface writes to.
 *
 * One question per kind, asked of that kind's own section. The picker used to
 * ask a coarse one as well — a closed list of kinds a WRITE grant admits,
 * offered whenever the grant could write anywhere — and that answer is the
 * grant's LEVEL with no scope term at all. A WRITE grant scoped to `["labs"]`
 * read as true and got a weight form the server refuses; one scoped to
 * `["documents"]`, which takes no delegated write at any level, got both.
 *
 * `writableDomains` is already the level × scope × route-table intersection,
 * so asking it per section answers both cases and the mood entry's
 * MANAGE-only create as well.
 */
const CAPTURE_KIND_DOMAIN: Readonly<Record<CaptureKind, ShareDomain | null>> = {
  measurement: "measurements",
  medication: "medications",
  mood: "mind",
  // A symptom occurrence is an illness-section write, admitted at WRITE.
  symptom: "illness",
  // A seizure is an illness-section write too (#1368), admitted at WRITE.
  seizure: "illness",
  // A workout goes through the batch ingest, which resolves the caller:
  // no grant reaches it, so it is offered in one's own record only.
  workout: null,
  // Life events are written by the record's owner only until their
  // writes join the audited delegable list; a delegate is never offered one.
  lifeEvent: null,
};

/** The order the chooser lists them in. */
export const CAPTURE_KIND_ORDER: ReadonlyArray<CaptureKind> = [
  "measurement",
  "medication",
  "mood",
  "symptom",
  "seizure",
  "workout",
  "lifeEvent",
];

/**
 * The kind whose form may actually be on screen.
 *
 * Gating the chooser is not enough, and the gap is widest exactly when it
 * matters. `resolveRecordCapabilities(undefined)` answers "your own record"
 * until `/api/auth/me` settles — deliberately, so no add button blanks on
 * every cold load — and the switch flow ends in a hard reload that wipes the
 * persisted query cache. So a delegate's first paint offers all kinds for
 * as long as that query takes. `chooseKind` refused an unoffered kind at tap
 * time and then never asked again, so a tap landing inside that window opened
 * a form and left it open once the answer arrived: the delegate ends up
 * standing on a form posting to a route the server refuses.
 *
 * Re-deriving the open form from the CURRENT offer is what closes it. Same
 * shape `/measurements` and the medication wizard already use (`open={x &&
 * capability}`) — a control that appears and withdraws is a much smaller lie
 * than one that stays and 403s.
 *
 * Pure and exported so the rule can be pinned without a click; an SSR test
 * cannot tap the button that opens the sheet.
 */
export function admittedCaptureKind(
  kind: CaptureKind | null,
  offered: ReadonlyArray<CaptureKind>,
): CaptureKind | null {
  return kind !== null && offered.includes(kind) ? kind : null;
}

/**
 * The capture kinds to offer, given what the record allows and which of its
 * modules are on. Exported pure so both rules can be pinned without opening a
 * sheet: an SSR test cannot tap the button that opens it.
 *
 * A kind whose module is off (`capture:<kind>` in the surface map) is not
 * offered: a Mood entry with the mood module off would post to a route that
 * refuses it. An absent module map (the account still loading) offers every
 * kind the record allows, the gate's default-on contract.
 */
export function visibleCaptureKinds(
  caps: Pick<RecordCapabilities, "canWriteDomain" | "inSharedRecord"> &
    Parameters<typeof holdsOwnerRights>[0],
  kinds: ReadonlyArray<CaptureKind>,
  modules?: SurfaceModuleMap | null,
): CaptureKind[] {
  return kinds.filter((kind) => {
    const domain = CAPTURE_KIND_DOMAIN[kind];
    // A kind outside every section takes the owner rule (#1615).
    const writable =
      domain === null ? holdsOwnerRights(caps) : caps.canWriteDomain(domain);
    return writable && isSurfaceVisible(`capture:${kind}`, modules);
  });
}

/**
 * The domain pages whose own form the tab bar's plus opens directly (domain
 * page template, rule 2). Every other page opens the chooser. A page belongs
 * here only when its own add button opens the same form; the button is then
 * hidden on a phone. The pages left out, each on purpose
 * (`header-add-pattern.test.ts` holds the list):
 * - medications, labs: their button opens a choice, not one form;
 * - cycle, illness, imaging: the capture forms do not include theirs;
 * - timeline: not a page of one domain, so the plus opens the chooser, which
 *   offers the life event its header button adds.
 */
export const CAPTURE_KIND_FOR_PATH: Readonly<Record<string, CaptureKind>> = {
  [WORKOUTS_HREF]: "workout",
  [PAGES.measurements]: "measurement",
  [PAGES.mood]: "mood",
};

export function captureKindForPath(
  pathname: string | null | undefined,
): CaptureKind | null {
  return pathname ? (CAPTURE_KIND_FOR_PATH[pathname] ?? null) : null;
}
