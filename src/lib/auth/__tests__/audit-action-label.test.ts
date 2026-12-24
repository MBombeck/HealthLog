/**
 * The audit log's words. The operator tells the rows and the filter's entries
 * apart, so no two actions the app writes may read the same in one family; an
 * action without a name shows its own code. The owner's security feed always
 * gets words.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";

import {
  NAMED_AUDIT_ACTIONS,
  auditActionLabelKey,
  auditActionText,
  securityEventLabelKey,
} from "../audit-action-label";
import { groupAuditActions } from "../audit-families";

function translator(locale: string): (key: string) => string {
  const messages = JSON.parse(
    readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
  );
  return (key) => {
    const text = key
      .split(".")
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown>)?.[part],
        messages,
      );
    if (typeof text !== "string") throw new Error(`${locale}: no ${key}`);
    return text;
  };
}

/** Every literal action an `auditLog("…")` call in the app writes. */
function writtenActions(): string[] {
  const found = new Set<string>();
  for (const entry of readdirSync(join(process.cwd(), "src"), {
    recursive: true,
    withFileTypes: true,
  })) {
    const path = join(entry.parentPath, entry.name);
    if (
      !entry.isFile() ||
      !/\.tsx?$/.test(entry.name) ||
      /__tests__|generated/.test(path)
    )
      continue;
    for (const match of readFileSync(path, "utf8").matchAll(
      /auditLog\(\s*"([^"]+)"/g,
    )) {
      found.add(match[1]);
    }
  }
  return [...found];
}

describe("the operator's audit log", () => {
  const written = writtenActions();

  it.each(locales)("tells every action of a family apart in %s", (locale) => {
    const t = translator(locale);
    const groups = groupAuditActions([
      ...new Set([...written, ...NAMED_AUDIT_ACTIONS]),
    ]);
    // The scan found the families, so an empty match cannot pass.
    expect(groups.map((group) => group.family)).toEqual([
      "auth",
      "documents",
      "sharing",
      "medication",
    ]);
    for (const { family, actions } of groups) {
      const texts = actions.map((action) => auditActionText(action, t));
      const twice = texts.filter((text, i) => texts.indexOf(text) !== i);
      expect(twice, family).toEqual([]);
    }
  });

  it("shows the code of an action nobody named", () => {
    const t = translator("en");
    expect(auditActionLabelKey("documents.inbound.store")).toBeNull();
    expect(auditActionText("documents.inbound.store", t)).toBe(
      "documents.inbound.store",
    );
    expect(auditActionText("auth.stepup.mint.failed", t)).toBe(
      "auth.stepup.mint.failed",
    );
    expect(auditActionText("auth.logout", t)).not.toBe("auth.logout");
    // Not a name inherited from the object itself.
    expect(auditActionLabelKey("toString")).toBeNull();
  });
});

describe("the owner's security feed", () => {
  it("always has words, the same ones where the action has a name", () => {
    expect(securityEventLabelKey("auth.login.passkey")).toBe(
      auditActionLabelKey("auth.login.passkey"),
    );
    expect(securityEventLabelKey("auth.mfa.enabled")).toBe(
      "settings.security.action.mfa",
    );
    expect(securityEventLabelKey("something.else")).toBe(
      "settings.security.action.other",
    );
  });
});
