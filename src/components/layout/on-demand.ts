"use client";

import {
  createElement,
  useEffect,
  useRef,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";
import { toast } from "sonner";

import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { isChunkLoadError } from "@/lib/pwa/chunk-reload";

/** One toast, however many parts of the same surface were lost. */
const TOAST_ID = "on-demand-failed";

/** One component whose code loads apart from the page. */
export interface OnDemand<P> {
  /**
   * Fetch the code, or join the fetch under way. A failure is forgotten, and
   * that of a joined fetch is not this call's: it asks once for itself. So a
   * tap on top of a load ahead does not close again over the other's error.
   */
  load: () => Promise<void>;
  /** `load` for an intent (a press, focus), where a failure says nothing. */
  preload: () => void;
  get: () => ComponentType<P> | null;
  subscribe: (listener: () => void) => () => void;
}

/**
 * Not `next/dynamic`: React keeps a lazy component's failure for good and
 * throws it into the page, so one lost file replaced the whole app with the
 * error screen. Here a failure stays with the caller, and the next `load`
 * asks again. Call it at module level.
 */
export function onDemand<P>(
  importer: () => Promise<ComponentType<P>>,
): OnDemand<P> {
  let component: ComponentType<P> | null = null;
  let pending: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const ask = () => {
    pending ??= importer().then(
      (loaded) => {
        component = loaded;
        for (const listener of listeners) listener();
      },
      (error: unknown) => {
        pending = null;
        throw error;
      },
    );
    return pending;
  };
  return {
    load: () => pending?.catch(ask) ?? ask(),
    preload: () => void ask().catch(() => undefined),
    get: () => component,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The component once its code is here, else null. Never starts the load. */
export function useLoaded<P>(part: OnDemand<P>): ComponentType<P> | null {
  return useSyncExternalStore(part.subscribe, part.get, () => null);
}

/**
 * The component behind `part`, loading it while `wanted`, with `loading` in
 * its place until then. If it does not arrive, a toast says so and `onFailed`
 * takes the request back; wanting it again tries again, so `wanted` has to
 * fall in between. Taken back while it loads, the arrival opens nothing.
 */
export function OnDemandPart<P extends object>({
  part,
  props,
  wanted = true,
  loading,
  onFailed,
}: {
  part: OnDemand<P>;
  props: P;
  wanted?: boolean;
  loading: ReactNode;
  onFailed: () => void;
}): ReactNode {
  const { t } = useTranslations();
  const loaded = useLoaded(part);
  const failed = useRef<(error: unknown) => void>(undefined);
  useEffect(() => {
    failed.current = (error) => {
      // Online and still no file: a deploy has replaced it, and only a new
      // page knows the new name. A reload drops what is typed on the page
      // underneath, so the person decides when.
      const replaced =
        navigator.onLine && error instanceof Error && isChunkLoadError(error);
      showErrorToast(t("common.loadFailed"), {
        id: TOAST_ID,
        action: replaced
          ? {
              label: t("version.updateAvailable.reload"),
              onClick: () => window.location.reload(),
            }
          : undefined,
      });
      const g = window as typeof window & {
        __healthlog_onError?: (err: unknown) => void;
      };
      g.__healthlog_onError?.(error);
      onFailed();
    };
  });
  const missing = wanted && loaded === null;
  useEffect(() => {
    if (!missing) return;
    let live = true;
    part.load().catch((error: unknown) => {
      if (live) failed.current?.(error);
    });
    return () => {
      live = false;
    };
  }, [part, missing]);
  const arrived = loaded !== null;
  useEffect(() => {
    if (arrived) toast.dismiss(TOAST_ID);
  }, [arrived]);
  // `createElement`: the component is one module's export, never a new one.
  return loaded ? createElement(loaded, props) : loading;
}
