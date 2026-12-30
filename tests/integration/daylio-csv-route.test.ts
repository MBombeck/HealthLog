/**
 * The Daylio import through its route, sent the way a browser sends it.
 *
 * Chrome and Safari put capitals into the multipart boundary
 * (`----WebKitFormBoundary…`), Node and Firefox do not. The route read the
 * form with a lowercased `Content-Type`, so the boundary no longer matched and
 * every import from those browsers was refused, while a request built with
 * `FormData` in a test went through.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { POST } from "@/app/api/import/daylio-csv/route";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

const BOUNDARY = "----WebKitFormBoundaryAbCdEf0123XyZ";
const CSV = [
  "full_date,date,weekday,time,mood,activities,note_title,note",
  "2025-03-02,March 2,Sunday,21:15,good,walk,,",
  "",
].join("\n");

let userId: string;

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  const user = await prisma.user.create({
    data: {
      username: "daylio-route",
      email: "daylio-route@example.test",
      timezone: "Europe/Berlin",
    },
  });
  userId = user.id;
  const session = await prisma.session.create({
    data: { userId, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

const send = (query: string, contentType: string) =>
  (POST as (request: NextRequest) => Promise<Response>)(
    new NextRequest(`http://localhost/api/import/daylio-csv${query}`, {
      method: "POST",
      headers: { "content-type": contentType },
      body: [
        `--${BOUNDARY}`,
        'Content-Disposition: form-data; name="file"; filename="daylio.csv"',
        "Content-Type: text/csv",
        "",
        CSV,
        `--${BOUNDARY}--`,
        "",
      ].join("\r\n"),
    }),
  );

it.each([
  ["multipart/form-data", "as Chrome writes it"],
  ["Multipart/Form-Data", "with a media type in capitals"],
])("takes a form of type %s, %s", async (type) => {
  const contentType = `${type}; boundary=${BOUNDARY}`;
  const checked = await send("?dryRun=1", contentType);
  expect(await checked.json()).toMatchObject({ data: { rows: 1, failed: 0 } });
  const imported = await send("", contentType);
  expect(imported.status).toBe(200);
  expect(await getPrismaClient().moodEntry.count({ where: { userId } })).toBe(
    1,
  );
});
