// Every file of the group must have run without a skipped test and have left
// its table; every line of a table that is not "ok" and not on the list of
// accepted ones counts as a find.
import { existsSync, readdirSync, readFileSync } from "node:fs";

const group = process.argv[2];
const { groups, known } = JSON.parse(
  readFileSync(new URL("groups.json", import.meta.url), "utf8"),
);
const accepted = JSON.parse(
  readFileSync(new URL("accepted.json", import.meta.url), "utf8"),
);
const faults = [];
const report = existsSync("journeys-report.json")
  ? JSON.parse(readFileSync("journeys-report.json", "utf8"))
  : { testResults: [], numPendingTests: 0 };
for (const name of groups[group].split(" ")) {
  const file = report.testResults.find((r) =>
    r.name.endsWith(`/${name}.test.ts`),
  );
  const states = (file?.assertionResults ?? []).map((a) => a.status);
  if (!states.length || states.some((s) => s !== "passed"))
    faults.push(`${name}: ${states.join(", ") || "did not run"}`);
}
const folder = "journeys-out";
const files = existsSync(folder) ? readdirSync(folder) : [];
if (!files.length) faults.push("no table was written");
if (group === "known-chains") {
  const lines = files
    .filter((f) => f.startsWith("known-"))
    .flatMap((f) => readFileSync(`${folder}/${f}`, "utf8").split("\n"))
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const played = new Set(lines.map((l) => l.seed));
  console.log(`played ${played.size} of ${known}`);
  if (played.size !== known) faults.push("not every known chain was played");
  for (const l of lines.filter((x) => "detail" in x)) {
    const isAccepted = accepted.known.includes(l.seed);
    console.log(
      `${isAccepted ? "accepted" : "FIND"} ${l.seed} ${l.rule}: ${l.detail}`,
    );
    if (!isAccepted) faults.push(`chain ${l.seed}`);
  }
} else {
  for (const f of files.filter((x) => x.endsWith(".txt"))) {
    const lines = readFileSync(`${folder}/${f}`, "utf8").split("\n");
    const table = lines.filter((l) => /^[^#\s].* \| /.test(l));
    const count = new Map();
    for (const l of table) {
      const verdict = l.slice(0, l.indexOf(" | ")).trim();
      count.set(verdict, (count.get(verdict) ?? 0) + 1);
    }
    for (const [verdict, n] of count) {
      const isFine =
        /^(ok|nothing offered)/i.test(verdict) ||
        n <= (accepted.tables[f]?.[verdict] ?? 0);
      console.log(`${isFine ? "  " : "! "}${f} ${n} ${verdict}`);
      if (!isFine) faults.push(`${f}: ${n} ${verdict}`);
    }
  }
}
console.log(
  faults.length ? `\n${faults.length} finds\n${faults.join("\n")}` : "\nclean",
);
process.exit(faults.length ? 1 : 0);
