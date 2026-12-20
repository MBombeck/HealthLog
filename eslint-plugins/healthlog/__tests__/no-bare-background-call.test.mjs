import { describe, it } from "vitest";
import { RuleTester } from "eslint";
import rule from "../no-bare-background-call.js";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: 2023, sourceType: "module" },
});

const SERVER = "/repo/src/lib/auth/login-response.ts";

ruleTester.run("no-bare-background-call", rule, {
  valid: [
    // The helper and an awaited call.
    {
      code: 'fireAndForget(() => recordSignInDevice(u), { action: "a.b.c" });',
      filename: SERVER,
    },
    { code: "await recordSignInDevice(u);", filename: SERVER },
    {
      code: "trackBackgroundTask(runDetached(() => work()).catch(() => {}));",
      filename: SERVER,
    },
    // A handler on a promise the code holds is bookkeeping, not a start.
    {
      code: "read.catch(() => memo.delete(id));",
      filename: SERVER,
    },
    { code: "void pending.then((o) => keep(o));", filename: SERVER },
    // Releasing a resource, by name.
    { code: "void provider.shutdown();", filename: SERVER },
    { code: "dispatcher?.destroy().catch(() => {});", filename: SERVER },
    // A listed site.
    {
      code: "startReminderWorker().catch(() => process.exit(1));",
      filename: "/repo/src/lib/jobs/reminder-worker.ts",
    },
    // Out of scope: client modules, browser-only folders, tests, logging.
    {
      code: '"use client";\nvoid queryClient.invalidateQueries({ queryKey });',
      filename: "/repo/src/app/settings/page.tsx",
    },
    {
      code: "void queryClient.prefetchQuery({ queryKey });",
      filename: "/repo/src/lib/queries/prefetch.ts",
    },
    {
      code: "void work();",
      filename: "/repo/src/lib/auth/__tests__/x.test.ts",
    },
    {
      code: "void work();",
      filename: "/repo/src/lib/logging/fire-and-forget.ts",
    },
    { code: "void work();", filename: "/repo/scripts/tool.ts" },
  ],
  invalid: [
    {
      code: "void recordSignInDevice({ userId });",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "recordSignInDevice" } }],
    },
    {
      code: 'auditLog("x", {}).catch(() => {});',
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "auditLog" } }],
    },
    {
      code: "void prisma.session.update({ where }).catch(() => {});",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "update" } }],
    },
    {
      code: "settleWithin(lookup(ip), 3000, null).then((r) => save(r));",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "settleWithin" } }],
    },
    {
      code: "void (async () => { await work(); })();",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "<expression>" } }],
    },
    {
      code: "queueMicrotask(() => flush());",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "queueMicrotask" } }],
    },
    {
      code: "setImmediate(() => flush());",
      filename: "/repo/src/app/api/x/route.ts",
      errors: [{ messageId: "bare", data: { name: "setImmediate" } }],
    },
  ],
});
