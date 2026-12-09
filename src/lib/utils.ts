import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * Tailwind CSS v4 merge rules. A theme font size such as `text-lg` sets
 * `line-height: var(--tw-leading, …)`, so an earlier `leading-*` still applies
 * in the CSS and must survive the merge. tailwind-merge keeps the v3 rule that
 * drops it (restored in 3.7.2 for compatibility); the empty override opts into
 * the v4 behaviour. A size with a line-height modifier (`text-lg/7`) still
 * replaces `leading-*`.
 */
const twMerge = extendTailwindMerge({
  override: { conflictingClassGroups: { "font-size": [] } },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
