import fs from "node:fs";
import path from "node:path";
import type { RunCommand, RunResult } from "../../src/install/claude-code.js";

/** Where the fake agy says it lives (from `where.exe agy`). */
export const FAKE_AGY = "C:\\fake-agy\\bin\\agy.exe";

/**
 * Antigravity's `agy plugin install|uninstall`, faked as agy 1.5.20 behaves: install copies the
 * folder to `<home>/.gemini/config/plugins/<name>` (replacing one there), uninstall deletes that
 * whole folder. `failFirst` makes the first installs fail as Windows does when a folder is busy.
 */
export function fakeAgy(home: string, options: { failFirst?: number; found?: boolean } = {}) {
  const calls: string[][] = [];
  let failures = options.failFirst ?? 0;
  const plugins = path.join(home, ".gemini", "config", "plugins");
  const run: RunCommand = (file, args): RunResult => {
    calls.push([file, ...args]);
    const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: "" });
    if (/where\.exe$/i.test(file)) {
      return options.found === false
        ? { code: 1, stdout: "", stderr: "not found" }
        : ok(`${FAKE_AGY}\r\n`);
    }
    if (file !== FAKE_AGY) return { code: 1, stdout: "", stderr: "unexpected program" };
    const [group, verb, target] = args;
    if (group === "plugin" && verb === "install" && target !== undefined) {
      if (failures > 0) {
        failures -= 1;
        return { code: 1, stdout: "", stderr: "Error: failed to copy plugin: Access is denied." };
      }
      const manifest = JSON.parse(fs.readFileSync(path.join(target, "plugin.json"), "utf8")) as {
        name: string;
      };
      const dest = path.join(plugins, manifest.name);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.mkdirSync(plugins, { recursive: true });
      fs.cpSync(target, dest, { recursive: true });
      return ok(`  [ok]    ${manifest.name}\n          Installed to ${dest}\n`);
    }
    if (group === "plugin" && verb === "uninstall" && target !== undefined) {
      fs.rmSync(path.join(plugins, target), { recursive: true, force: true });
      return ok(`Uninstalled plugin "${target}"\n`);
    }
    return { code: 1, stdout: "", stderr: "unknown command" };
  };
  /** The agy commands run, without the folder a staged install came from. */
  const commands = () =>
    calls
      .filter((c) => c[0] === FAKE_AGY)
      .map((c) => c.slice(1, 3).join(" ") + (c[2] === "uninstall" ? ` ${c[3] ?? ""}` : ""));
  return { run, calls, commands };
}
