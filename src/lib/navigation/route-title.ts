import { useLayoutEffect } from "react";

import { formatDocumentTitle } from "./document-title";

/**
 * Every route names itself in `document.title`.
 *
 * Next's route announcer speaks a client navigation only when
 * `document.title` changes, and the root metadata title is the same word on
 * every page, so a screen reader heard nothing when the page changed (WCAG
 * 2.4.2), and history, tabs, bookmarks and the app switcher showed one name
 * for all of them. Most pages are client components and cannot export
 * metadata, so the name is set here, from the i18n names the navigation
 * already renders.
 *
 * Two layers, deepest wins:
 *
 *  - The app shell names the page after the navigation destination it sits
 *    under, a record's page after its kind (`navRouteTitleKey` in
 *    `nav-model.ts`): `/labs` is "Labs", `/labs/<id>` "Lab result".
 *  - A surface below it that knows a more precise name (the Settings and
 *    Admin shells' section heading, an Insights sub-page) claims it with
 *    `useDocumentTitle`. One claim per page; the newest one wins.
 *
 * With neither, the route's own metadata title stands (and is put back
 * where this layer wrote over it): a page outside the app shell's navigation exports one
 * (`routeTitleMetadata`), as the legal pages, the clinician view and the
 * setup flow already did.
 *
 * `src/__tests__/route-title-guard.test.ts` holds every page route to one of
 * these ways.
 */

let shellName: string | null = null;
const claims: Array<{ name: string }> = [];
let observer: MutationObserver | null = null;

/**
 * The metadata `<title>` this layer last wrote over, and what it said before.
 * React does not rewrite a title whose props did not change, so a page that
 * names nothing (a refusal panel, a loading shell) would keep the previous
 * page's name; it gets its own metadata text back instead.
 */
let overwritten: { el: Element; original: string; written: string } | null =
  null;

function apply(): void {
  if (typeof document === "undefined") return;
  const name = claims.at(-1)?.name ?? shellName;
  const el = document.querySelector("title");
  if (name === null) {
    if (overwritten?.el === el && el?.textContent === overwritten.written) {
      el.textContent = overwritten.original;
    }
    overwritten = null;
    return;
  }
  const next = formatDocumentTitle(name);
  if (document.title === next) return;
  if (
    el &&
    (overwritten?.el !== el || el.textContent !== overwritten.written)
  ) {
    overwritten = { el, original: el.textContent ?? "", written: next };
  }
  document.title = next;
  if (overwritten) overwritten.written = document.title;
}

/**
 * Next mounts a fresh metadata `<title>` for every page it navigates to, and
 * a late one (streamed metadata) can land after the commit that set ours.
 * React places it ahead of the existing one, so it would become the
 * document's title again; put the name back whenever a title is inserted.
 */
function watchHead(): void {
  if (observer !== null || typeof MutationObserver === "undefined") return;
  if (typeof document === "undefined" || !document.head) return;
  observer = new MutationObserver(apply);
  observer.observe(document.head, { childList: true });
}

/** The app shell's layer: the navigation destination's name, or null. */
export function useShellDocumentTitle(name: string | null): void {
  useLayoutEffect(() => {
    shellName = name;
    watchHead();
    apply();
    return () => {
      shellName = null;
      apply();
    };
  }, [name]);
}

/**
 * A surface's own name for the page it renders. Null claims nothing (a name
 * still loading, a branch that is not the page).
 */
export function useDocumentTitle(name: string | null | undefined): void {
  const value = name?.trim() ? name : null;
  useLayoutEffect(() => {
    if (value === null) return;
    const claim = { name: value };
    claims.push(claim);
    watchHead();
    apply();
    return () => {
      const at = claims.indexOf(claim);
      if (at !== -1) claims.splice(at, 1);
      apply();
    };
  }, [value]);
}
