"use client";

import dynamic from "next/dynamic";

/**
 * The Telegram Mini App bootstrap, loaded after hydration. Almost every visit
 * arrives from a browser, so keeping the bootstrap and the API-fetch contract
 * out of the shared first load costs a request only where a Mini App opens.
 */
const Bootstrap = dynamic(
  () =>
    import("./telegram-webapp-bootstrap").then(
      (mod) => mod.TelegramWebAppBootstrap,
    ),
  { ssr: false },
);

export function TelegramWebAppMount() {
  return <Bootstrap />;
}
