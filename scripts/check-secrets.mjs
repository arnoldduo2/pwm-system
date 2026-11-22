// Fails when a file that git would commit contains something shaped like a real secret.
// Lines containing the marker FAKE are fixtures for the redaction benchmark and are skipped.
import { execFileSync } from "node:child_process";
import fs from "node:fs";

const PATTERNS = [
  /sk-ant-[A-Za-z0-9_-]{20,}/,
  /sk-[A-Za-z0-9]{32,}/,
  /gh[pousr]_[A-Za-z0-9]{30,}/,
  /xox[abprs]-[A-Za-z0-9-]{10,}/,
  /AKIA[0-9A-Z]{16}/,
  /AIza[0-9A-Za-z_-]{35}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
];

// -z: NUL-separated and never quoted, so names with non-ASCII characters are scanned too.
const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  { encoding: "utf8" },
)
  .split("\0")
  .filter((f) => f && f !== "plugin/server/brain.mjs" && f !== "pnpm-lock.yaml");

const hits = [];
for (const file of files) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    continue;
  }
  text.split("\n").forEach((line, i) => {
    if (line.includes("FAKE")) return;
    if (PATTERNS.some((p) => p.test(line))) hits.push(`${file}:${String(i + 1)}`);
  });
}

if (hits.length > 0) {
  console.error(`Possible secrets found (values not shown):\n${hits.join("\n")}`);
  process.exit(1);
}
console.log(`check-secrets: ${String(files.length)} files clean`);
