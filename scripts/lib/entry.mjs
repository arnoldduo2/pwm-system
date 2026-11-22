// Shared by the scripts: true when the module at `url` is the file node was asked to run.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function isEntryPoint(url) {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const canon = (p) => {
      const real = path.normalize(fs.realpathSync(p));
      return process.platform === "win32" ? real.toLowerCase() : real;
    };
    return canon(entry) === canon(fileURLToPath(url));
  } catch {
    return false;
  }
}
