"use client";

/**
 * A person's own text, cut to a few lines with a way to the rest.
 *
 * One building block for every clamped note: a visit's reason and outcome,
 * a mood note, a side-effect note, a medication's note, a measurement's
 * comment. The clamp is CSS `line-clamp` only (the browser sets the
 * ellipsis), the line breaks the person typed are kept, and the text is plain
 * React children, never markup. The clamp changes nothing else about the
 * text: its size and style are the caller's.
 *
 * Whether the text is cut is a layout fact, measured after layout and again
 * when the text changes size. Only then is the toggle offered (and while the
 * text is open, so it can close again): a short note gets no control. The
 * toggle is a chevron at the end of the text's last line, so it adds no row,
 * with `aria-expanded` and `aria-controls`; a card that opens two texts at
 * once (a visit) sets it under both, in a row as tall as its icon. It is a sibling of the text,
 * never inside a button, so it reads the same for someone who may edit the
 * record and for a delegate who may only read it.
 *
 * `clamped-text-guard.test.ts` holds every `line-clamp-*` on a person's text
 * to this file.
 */
import {
  useId,
  useLayoutEffect,
  useState,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";

export type ClampLines = 2 | 3;

/** Literal classes, so Tailwind sees them. */
const CLAMP: Record<ClampLines, string> = {
  2: "line-clamp-2",
  3: "line-clamp-3",
};

/** The clamp class for a text that is not open; nothing once it is. */
export function clampClass(
  lines: ClampLines,
  open: boolean,
): string | undefined {
  return open ? undefined : CLAMP[lines];
}

/**
 * Whether any of the clamped texts is cut. `text` is what the texts say, so a
 * changed note is measured again.
 */
export function useClampCut(
  first: RefObject<HTMLElement | null>,
  second: RefObject<HTMLElement | null> | null,
  open: boolean,
  text: string,
): boolean {
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    if (open) return;
    const els = [first.current, second?.current ?? null].filter(
      (el): el is HTMLElement => el !== null,
    );
    // +1 tolerates sub-pixel rounding at fractional zoom levels.
    const measure = () =>
      setCut(els.some((el) => el.scrollHeight > el.clientHeight + 1));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const el of els) observer.observe(el);
    return () => observer.disconnect();
  }, [first, second, open, text]);
  return cut;
}

/** Opens cut text in place and closes it again, under the text. */
export function ClampToggle({
  open,
  controls,
  onToggle,
  slot = "clamped-text-toggle",
  inline = false,
}: {
  open: boolean;
  /** The ids of the texts it opens, space-separated. */
  controls: string;
  onToggle: () => void;
  slot?: string;
  /** In the last line of one text, instead of a row under the texts. */
  inline?: boolean;
}) {
  const { t } = useTranslations();
  // The row is as tall as the icon; the button's hit area overflows it, so
  // the text's block grows by the icon and not by a button-high strip.
  return (
    <div
      className={
        inline
          ? "absolute right-0 bottom-0 flex h-5 items-center"
          : "flex h-4 items-center justify-end"
      }
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        data-slot={slot}
        aria-expanded={open}
        aria-controls={controls}
        aria-label={t("common.showFullText")}
        onClick={onToggle}
      >
        <ChevronDown
          aria-hidden
          className={cn("size-4 transition-transform", open && "rotate-180")}
        />
      </Button>
    </div>
  );
}

/**
 * One clamped text with its own toggle. Open state is its own unless the
 * caller holds it (`open` with `onOpenChange`).
 */
export function ClampedText({
  children,
  text,
  lines,
  className,
  slot,
  toggleSlot,
  open: openProp,
  onOpenChange,
}: {
  /** What to show; the text itself when omitted. */
  children?: ReactNode;
  /** The text as a string, so a changed note is measured again. */
  text: string;
  lines: ClampLines;
  className?: string;
  /** `data-slot` of the text. */
  slot?: string;
  /** `data-slot` of the toggle. */
  toggleSlot?: string;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const ref = useRef<HTMLParagraphElement | null>(null);
  const id = useId();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = openProp ?? ownOpen;
  const cut = useClampCut(ref, null, open, text);
  const toggle = () => {
    if (onOpenChange) onOpenChange(!open);
    else setOwnOpen(!open);
  };
  return (
    <div className="relative min-w-0">
      <p
        ref={ref}
        id={id}
        data-slot={slot}
        className={cn(
          "break-words whitespace-pre-wrap",
          className,
          clampClass(lines, open),
          // Room in the last line for the chevron, once there is one.
          (cut || open) && "pr-8",
        )}
      >
        {children ?? text}
      </p>
      {cut || open ? (
        <ClampToggle
          open={open}
          controls={id}
          onToggle={toggle}
          slot={toggleSlot}
          inline
        />
      ) : null}
    </div>
  );
}
