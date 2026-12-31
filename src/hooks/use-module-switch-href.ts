"use client";

import {
  holdsGuardianSurfaces,
  useRecordCapabilities,
} from "@/hooks/use-record-capabilities";
import { moduleSwitchHref } from "@/lib/modules/groups";
import type { ModuleKey } from "@/lib/modules/registry";

/**
 * Where the person at the keyboard turns a module of the record on screen on
 * or off, or null when that is not theirs to change: only the record's own
 * person and the guardian of a managed profile have the switches.
 */
export function useModuleSwitchHref(): (key: ModuleKey) => string | null {
  const caps = useRecordCapabilities();
  return (key) =>
    holdsGuardianSurfaces(caps)
      ? moduleSwitchHref(key, caps.inSharedRecord)
      : null;
}
