// Reads what the chains wrote: every seed must be there, no rule broken.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [wanted, folder] = [Number(process.argv[2]), process.argv[3]];
const lines = readdirSync(folder)
  .filter((name) => name.endsWith(".jsonl"))
  .flatMap((name) => readFileSync(join(folder, name), "utf8").split("\n"))
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const stops = lines.filter((line) => "detail" in line);
const played = new Set(lines.filter((l) => "did" in l).map((l) => l.seed));

console.log(`played ${played.size} of ${wanted}, stopped ${stops.length}`);
for (const stop of stops)
  console.log(
    `${stop.seed} ${stop.rule}, ${stop.op}: ${stop.detail}\n    ${stop.log.join("\n    ")}`,
  );
if (played.size !== wanted || stops.length > 0) process.exit(1);
