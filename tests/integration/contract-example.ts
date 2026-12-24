/**
 * Real request and response bodies out of a test run, one JSON file each, for
 * the clients that build against the same contract. Written only when
 * `CONTRACT_EXAMPLES_DIR` names a directory, so an ordinary run writes
 * nothing. The bodies are the test's own invented data.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function contractExample(
  route: string,
  kind: "request" | "response",
  body: unknown,
): void {
  const dir = process.env.CONTRACT_EXAMPLES_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${route}.${kind}.json`),
    `${JSON.stringify(body, null, 2)}\n`,
  );
}
