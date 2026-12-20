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
    // Releasing a resource at a listed site.
    {
      code: "void provider.shutdown();",
      filename: "/repo/src/lib/notifications/senders/apns.ts",
    },
    // A bare call to something not known to return a promise.
    { code: "list.push(item);", filename: SERVER },
    {
      code: 'import { judgeJobRun } from "@/lib/jobs/job-run-report";\njudgeJobRun(c);',
      filename: `${process.cwd()}/src/lib/jobs/some-job.ts`,
    },
    { code: "function f() {} f();", filename: SERVER },
    // An awaited async function, a synchronous timer callback.
    { code: "async function w() {} await w();", filename: SERVER },
    { code: "setTimeout(() => flush(), 10);", filename: SERVER },
    {
      code: "trackBackgroundTask(runDetached(() => w()).catch(() => {}));",
      filename: SERVER,
    },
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
    // Resource releases are bound to their sites, not allowed by name.
    {
      code: "void session.destroy();",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "destroy" } }],
    },
    // A void call anywhere: timer and iteration callbacks, && and ? :.
    {
      code: "setTimeout(() => void work(), 10);",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "work" } }],
    },
    {
      code: "setInterval(() => void refresh(), 10);",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "refresh" } }],
    },
    {
      code: "items.forEach((i) => void work(i));",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "work" } }],
    },
    {
      code: "ready ? void a() : void b();",
      filename: SERVER,
      errors: [
        { messageId: "bare", data: { name: "a" } },
        { messageId: "bare", data: { name: "b" } },
      ],
    },
    // An async callback handed to a timer.
    {
      code: "setTimeout(async () => { await work(); }, 10);",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "setTimeout" } }],
    },
    {
      code: "setInterval(async function () { await work(); }, 10);",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "setInterval" } }],
    },
    // A forgotten await: a local async function, a Prisma query.
    {
      code: "async function work() {} work();",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "work" } }],
    },
    {
      code: "const work = async () => {}; work();",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "work" } }],
    },
    {
      code: "prisma.user.update({ where, data });",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "update" } }],
    },
    // A forgotten await on an async export of an imported module, resolved
    // from the real file it names.
    {
      code: 'import { reportJobRun } from "@/lib/jobs/job-run-report";\nreportJobRun(input);',
      filename: `${process.cwd()}/src/lib/jobs/some-job.ts`,
      errors: [{ messageId: "bare", data: { name: "reportJobRun" } }],
    },
    // A handle the registry cannot hold: it may reject.
    {
      code: "trackBackgroundTask(runDetached(() => work()));",
      filename: SERVER,
      errors: [{ messageId: "bare", data: { name: "trackBackgroundTask" } }],
    },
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
