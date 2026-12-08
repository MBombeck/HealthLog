"use client";

import { useEffect } from "react";

import { apiFetchRaw } from "@/lib/api/api-fetch";

/**
 * Sign the Mini App in as the account its bot chat is paired with.
 *
 * Telegram loads the same web app in its webview, which starts with an empty
 * cookie jar — and `/auth/login` is exactly where a logged-out visitor lands.
 * The page therefore posts the `initData` Telegram injected (signed with the
 * bot's token) to `/api/auth/telegram`; that route resolves the Telegram id to
 * the paired account and mints the ordinary session cookie. One attempt per
 * page load, only on the sign-in pages: the dashboard should never re-mint a
 * session it already has.
 *
 * Outside Telegram nothing happens — `window.Telegram` is absent and the
 * component is inert, which is why it is mounted unconditionally in the shell.
 */

interface TelegramWebApp {
  initData?: string;
  ready?: () => void;
  expand?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  colorScheme?: "light" | "dark";
  themeParams?: Record<string, string>;
}

declare global {
  interface Window {
    Telegram?: { WebApp?: TelegramWebApp };
  }
}

const ATTEMPT_KEY = "healthlog.tgWebAppAuth";

export function TelegramWebAppBootstrap() {
  useEffect(() => {
    const webApp = window.Telegram?.WebApp;
    const initData = webApp?.initData;
    if (!webApp || !initData) return;

    webApp.ready?.();
    webApp.expand?.();

    // Only the sign-in surface needs this; anywhere else the session already
    // exists (or the user is browsing publicly).
    if (!window.location.pathname.startsWith("/auth")) return;
    if (window.sessionStorage.getItem(ATTEMPT_KEY) === "1") return;
    window.sessionStorage.setItem(ATTEMPT_KEY, "1");

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);

    void (async () => {
      try {
        // A deliberate Response-level call: the answer's only useful part
        // is whether the session cookie was set, and a refusal needs no body.
        const response = await apiFetchRaw("/api/auth/telegram", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ initData }),
          credentials: "same-origin",
          signal: controller.signal,
        });
        if (!response.ok) return;
        // The cookie is set: a full navigation (not a refresh) so every server
        // component re-reads the session instead of the cached login tree.
        window.location.replace("/");
      } catch {
        // A failed auto-login is not worth a message — the password form is
        // right there, fully usable.
      } finally {
        window.clearTimeout(timer);
      }
    })();

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);

  return null;
}
