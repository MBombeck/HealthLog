/**
 * What a failed write says about the next one (`writeFailureKind`): the one
 * decision behind "final for this entry" and "send the batch again".
 */
import { describe, expect, it } from "vitest";

import { isContentRefusal, writeFailureKind } from "../prisma-errors";

/** A Prisma error over the pg driver adapter, as a route catches it. */
const adapterError = (code: string, originalCode: string) =>
  Object.assign(new Error("query failed"), {
    code,
    meta: { driverAdapterError: { cause: { originalCode } } },
  });

describe("writeFailureKind", () => {
  it.each([
    ["a check constraint", adapterError("P2004", "23514"), "refused"],
    ["a missing parent", adapterError("P2003", "23503"), "refused"],
    ["a value out of range", adapterError("P2010", "22003"), "refused"],
    ["a value too long", { code: "P2000" }, "refused"],
    ["a row that landed meanwhile", adapterError("P2002", "23505"), "other"],
    ["the statement timeout", adapterError("P2010", "57014"), "busy"],
    ["a lock timeout", adapterError("P2010", "55P03"), "busy"],
    ["a deadlock", adapterError("P2034", "40P01"), "busy"],
    ["the transaction's own limit", { code: "P2028" }, "busy"],
    ["too many connections", { code: "53300" }, "busy"],
    ["a server shutting down", { code: "57P01" }, "unreachable"],
    ["no server", { code: "P1001" }, "unreachable"],
    ["an error without a code", new Error("socket hang up"), "other"],
    ["the pool's own timeout", new Error("timeout exceeded"), "other"],
  ])("%s", (_name, err, kind) => {
    expect(writeFailureKind(err)).toBe(kind);
    expect(isContentRefusal(err)).toBe(kind === "refused");
  });
});
