"use client";

import { useState } from "react";

import { useDisplayTimezone } from "@/lib/i18n/context";

/**
 * The profile's zone, held for as long as a form is open. A field's text only
 * means an instant together with the zone it was written in: when the
 * profile's zone changes under an open form (another tab, a fresh account
 * read), the same text read in the new zone would be a time hours off (#2279).
 *
 * A form that mounts when it opens passes nothing. A list that keeps its
 * editor's state itself passes what is being edited: null follows the profile,
 * and every other value holds the zone from the moment it is set.
 */
export function useFormTimezone(editing: unknown = true): string {
  const current = useDisplayTimezone();
  const [held, setHeld] = useState({ editing, timeZone: current });
  const closed = editing === null;
  if (held.editing !== editing || (closed && held.timeZone !== current)) {
    setHeld({ editing, timeZone: current });
    return current;
  }
  return held.timeZone;
}
