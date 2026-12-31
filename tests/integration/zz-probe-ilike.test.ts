import { it } from "vitest";
import { likeLiteral } from "@/lib/db-like";
import { getPrismaClient } from "./setup";
it("probe", async () => {
  const db = getPrismaClient();
  const [l] = await db.$queryRawUnsafe<unknown[]>(
    "SELECT datcollate, datctype, datlocprovider::text, version() FROM pg_database WHERE datname = current_database()",
  );
  console.log("PROBE", JSON.stringify(l));
  for (const [q, v] of [
    ["istanbul", "İstanbul"], ["İstanbul", "istanbul"], ["ISTANBUL", "İstanbul"], ["ISTANBUL", "istanbul"],
    ["İSTANBUL", "İstanbul"], ["istanbul", "ISTANBUL"],
    ["kırmızı", "Kırmızı"], ["kirmizi", "Kırmızı"], ["KIRMIZI", "Kırmızı"], ["kırmızı", "KIRMIZI"],
    ["ırmak", "Irmak"], ["Irmak", "ırmak"], ["üre", "Üre"], ["muller", "Müller"], ["łódź", "Łódź"], ["иван", "Иван"],
  ]) {
    const [r] = await db.$queryRawUnsafe<{ m: boolean }[]>("SELECT $1::text ILIKE $2::text AS m", v, `%${likeLiteral(q)}%`);
    console.log("PROBE", q, "->", v, r.m);
  }
});
