import { useEffect, type RefObject } from "react";

/** Room left of the pill: clear of the row's edge fade (2rem), so the end of
 * the pill before it shows that the row goes on. */
const LEAD = 40;

/**
 * Brings the current page's pill into view in a `SubNavRow`, when the page
 * or the set of pills (`key`) changes. Without it a page whose pill stands
 * past the row's edge opened on the row's start, and nothing said where one
 * was.
 *
 * Moves the row's own sideways offset and nothing else, at once:
 * `scrollIntoView` walks every scrolling ancestor and can nudge the page, and
 * a smooth scroll sweeps the row from its start on every tap.
 */
export function useActivePillInView(
  row: RefObject<HTMLElement | null>,
  key: string | null,
) {
  useEffect(() => {
    const el = row.current;
    const pill = el?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!el || !pill) return;
    const box = el.getBoundingClientRect();
    const { left, right } = pill.getBoundingClientRect();
    // Already whole and clear of both edge fades: the row stays where it is.
    if (left >= box.left + (el.scrollLeft > 0 ? LEAD : 0)) {
      const more = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      if (right <= box.right - (more ? LEAD : 0)) return;
    }
    const offset = left - box.left;
    el.scrollTo({ left: el.scrollLeft + offset - LEAD, behavior: "auto" });
  }, [row, key]);
}
