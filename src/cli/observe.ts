import fs from "node:fs";
import path from "node:path";
import { allowlistDir, allowlistFile, loadAllowlist } from "../config/allowlist.js";
import {
  applyProfile,
  profileChange,
  profileHasBlock,
  ProfileError,
  removalChange,
  removeProfileBlock,
} from "../observer/profile.js";
import { snippetFor, type ObserveShell } from "../observer/shell-snippets.js";
import { spoolPaths, syncRootsFile } from "../observer/spool-files.js";

/**
 * `brain observe install | uninstall | status` (wave 4). The only command that touches a shell
 * profile, and it does so only at a terminal, after showing the exact block and the file it goes
 * into and getting a typed yes. It never opens the store.
 */

export interface ObserveIo {
  out(text: string): void;
  err(text: string): void;
  confirm(question: string): Promise<boolean>;
  readonly interactive: boolean;
  readonly home: string;
  readonly now?: (() => Date) | undefined;
}

const USAGE =
  "Usage: brain observe install|uninstall|status --shell powershell|bash [--profile <file>]";

/** Where a profile is by default, under the home folder given (never read from the shell). */
export function defaultProfile(shell: ObserveShell, home: string): string {
  return shell === "powershell"
    ? path.join(home, "Documents", "WindowsPowerShell", "Microsoft.PowerShell_profile.ps1")
    : path.join(home, ".bashrc");
}

function isShell(value: string | undefined): value is ObserveShell {
  return value === "powershell" || value === "bash";
}

export async function runObserve(
  action: string | undefined,
  options: { shell: string | undefined; profile: string | undefined },
  io: ObserveIo,
): Promise<number> {
  if (
    (action !== "install" && action !== "uninstall" && action !== "status") ||
    !isShell(options.shell)
  ) {
    io.err(USAGE);
    return 2;
  }
  const shell = options.shell;
  const configDir = allowlistDir(io.home);
  const paths = spoolPaths(configDir);
  const profile = path.resolve(options.profile ?? defaultProfile(shell, io.home));
  const now = io.now?.() ?? new Date();

  if (action === "status") {
    const allowed = loadAllowlist(configDir);
    let spool = "no spool yet";
    try {
      spool = `${String(fs.statSync(paths.spool).size)} bytes waiting`;
    } catch {
      // No spool yet.
    }
    let last = "never";
    try {
      last = fs.readFileSync(paths.lastIngest, "utf8").trim();
    } catch {
      // Never.
    }
    io.out(
      [
        `Shell observer (${shell}):`,
        `  profile ${profile}: ${profileHasBlock(shell, profile) ? "block installed" : "not installed"}`,
        `  allowlist: ${allowed.state === "ok" ? `ok, shell capture ${allowed.shell ? "on" : "off"}` : allowed.state}`,
        `  spool: ${spool}`,
        `  last ingest: ${last}`,
      ].join("\n"),
    );
    return 0;
  }

  if (!io.interactive) {
    io.err(
      `brain observe ${action} needs you at an interactive terminal: it changes a shell profile. Nothing was changed.`,
    );
    return 1;
  }

  try {
    if (action === "install") {
      const allowed = loadAllowlist(configDir);
      if (allowed.state !== "ok" || !allowed.shell) {
        io.err(
          `Shell capture is not allowed yet. Write ${allowlistFile(configDir)} by hand with roots and "observe": { "shell": true }, then run this again (brain allowlist show). Nothing was changed.`,
        );
        return 1;
      }
      const snippet = snippetFor(shell, paths.spool, paths.roots);
      const change = profileChange(shell, profile, snippet);
      if (!change.changed) {
        syncRootsFile(allowed, paths.roots);
        io.out(`The block is already in ${profile}. Nothing was changed.`);
        return 0;
      }
      io.out(
        [
          `This adds the block below to ${profile}${fs.existsSync(profile) ? " (a backup copy is made first)" : " (the file does not exist yet and will be created)"}:`,
          "",
          snippet,
          "",
          "It records, for folders on your allowlist only, the program name, at most one subcommand word,",
          "the exit code, the time and the folder of each command: never arguments, paths or values.",
        ].join("\n"),
      );
      if (!(await io.confirm(`Type yes to change ${profile}`))) {
        io.err("Not confirmed. Nothing was changed.");
        return 1;
      }
      const written = applyProfile(shell, profile, snippet, { create: true, now });
      syncRootsFile(allowed, paths.roots);
      io.out(
        written.backup === null
          ? `Added the block to ${profile}. Open a new shell to start.`
          : `Added the block to ${profile}; the old file is kept at ${written.backup}. Open a new shell to start.`,
      );
      return 0;
    }

    // uninstall
    const change = removalChange(shell, profile);
    if (!change.changed) {
      io.out(`There is no Project Brain block in ${profile}. Nothing was changed.`);
      return 0;
    }
    io.out(
      `This removes only the block between the Project Brain markers from ${profile} (a backup copy is made first).`,
    );
    if (!(await io.confirm(`Type yes to change ${profile}`))) {
      io.err("Not confirmed. Nothing was changed.");
      return 1;
    }
    const written = removeProfileBlock(shell, profile, { now });
    io.out(
      `Removed the block from ${profile}${written.backup === null ? "" : `; the old file is kept at ${written.backup}`}.`,
    );
    return 0;
  } catch (err) {
    if (err instanceof ProfileError) {
      io.err(err.message);
      return 1;
    }
    throw err;
  }
}
