import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { runCli, type CliIo } from "./cli/main.js";
import { killTreeArgs, makeRunner, type RunCommand } from "./install/claude-code.js";
import { createMcpServer, endOnSignals } from "./mcp/server.js";
import { programPath, refuseCurrentFolderSearch, spawnProgram } from "./config/executables.js";
import { startUiServer } from "./ui/server.js";
import { createTerminal } from "./ui/announce.js";
import { assertPageFiles } from "./ui/static.js";
import type { UiEvent } from "./ui/types.js";

// Before anything is started: hooks, the MCP server and the CLI all run through this file.
refuseCurrentFolderSearch();

const STDIN_WAIT_MS = 2000;

/** Reads all of stdin, giving up quietly if a host never closes it. */
function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve("");
      return;
    }
    const chunks: Buffer[] = [];
    const onData = (chunk: Buffer) => chunks.push(chunk);
    const finish = () => {
      clearTimeout(timer);
      // Let go of stdin completely: a host that keeps the pipe open must not keep us alive.
      process.stdin.off("data", onData);
      process.stdin.off("end", finish);
      process.stdin.off("error", finish);
      process.stdin.pause();
      process.stdin.destroy();
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const timer = setTimeout(finish, STDIN_WAIT_MS);
    process.stdin.on("data", onData);
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}

/**
 * Ask the person at the terminal to type "yes". Without a terminal the answer is no: a command
 * run by an agent's shell tool can never confirm for the owner.
 */
function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return Promise.resolve(false);
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase() === "yes");
    });
  });
}

/** One line typed at the terminal. Without a terminal there is nobody to ask. */
function ask(question: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return Promise.resolve("");
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

/**
 * Run a program and wait. A `.cmd` on Windows goes through cmd.exe with arguments that were
 * checked first (spawnPlan); stdin is closed, so nothing it starts can wait for an answer. On a
 * timeout the whole tree is stopped with the system's own taskkill, not just cmd.exe.
 */
const givenRoot = process.env["SystemRoot"] ?? "";
const systemRoot = path.win32.isAbsolute(givenRoot) ? givenRoot : "C:\\Windows";
const run: RunCommand = makeRunner({
  spawn: spawnProgram,
  killTree: (pid) => {
    spawnSync(path.win32.join(systemRoot, "System32", "taskkill.exe"), [...killTreeArgs(pid)], {
      windowsHide: true,
      stdio: "ignore",
      timeout: 10_000,
    });
  },
  platform: process.platform,
  comSpec: process.env["ComSpec"],
});

const self = fileURLToPath(import.meta.url);

/** Opens the link in the default browser, without a shell and without a window of its own. */
function openInBrowser(link: string): void {
  const windows = process.platform === "win32";
  const opener = windows
    ? path.win32.join(systemRoot, "System32", "cmd.exe")
    : programPath(process.platform === "darwin" ? "open" : "xdg-open", { cwd: os.tmpdir() });
  if (opener === null) return;
  const args = windows ? ["/c", "start", '""', link] : [link];
  try {
    const child = spawn(opener, args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      windowsVerbatimArguments: windows,
    });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // The link is printed as well.
  }
}

const io: CliIo = {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  readStdin,
  startMcp: async (service, cwd, options) => {
    const server = createMcpServer(service, cwd, undefined, options);
    endOnSignals(server, process, () => process.exit(0));
    await server.connect(new StdioServerTransport());
  },
  startUi: async (service, options) => {
    const staticDir = path.join(path.dirname(self), "..", "ui");
    // Before the server, the lock and any link: a missing page is said at the terminal.
    assertPageFiles(staticDir);
    // Each browser that connects is said at this terminal; the server cannot hear the owner,
    // so the terminal is created once the server exists.
    let announce: ((event: UiEvent) => void) | null = null;
    const ui = await startUiServer({
      service,
      port: options.port,
      staticDir,
      now: () => new Date(),
      onEvent: (event) => announce?.(event),
    });
    const say = (line: string): void => {
      process.stdout.write(`${line}\n`);
    };
    const terminal = createTerminal(ui, say);
    announce = terminal.onEvent;
    const first = ui.link();
    process.stdout.write(`Project Brain is at ${first}\n`);
    if (options.open) openInBrowser(first);
    if (process.stdin.isTTY) {
      process.stdout.write("Press Enter for a new link, Ctrl+C to stop.\n");
    }
    // `brain ui` starts only from a real terminal (the CLI checks stdin and stdout), so stdin is
    // the owner's keyboard. If it is not a terminal anyway, a line on it is not the owner's key
    // press: it is not read at all, and the first link is the only one of this run.
    const lines =
      process.stdin.isTTY ? readline.createInterface({ input: process.stdin }) : null;
    if (lines === null) {
      process.stdout.write(
        "No terminal on stdin: a second connection and the cut-off key are not available in this run.\n",
      );
    } else {
      lines.on("line", terminal.onLine);
    }
    const stop = () => {
      lines?.close();
      terminal.close();
      void ui.close().then(() => process.exit(0));
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  },
  confirm,
  ask,
  interactive: process.stdin.isTTY && process.stdout.isTTY,
  env: process.env,
  cwd: process.cwd(),
  moduleDir: path.dirname(self),
  bundlePath: self,
  nodePath: process.execPath,
  home: os.homedir(),
  appData: process.env["APPDATA"] ?? path.join(os.homedir(), "AppData", "Roaming"),
  localAppData: process.env["LOCALAPPDATA"] ?? path.join(os.homedir(), "AppData", "Local"),
  run,
};

try {
  const code = await runCli(process.argv.slice(2), io);
  // null: an MCP server is running on stdio and the process must stay alive.
  if (code !== null) process.exitCode = code;
} catch (err) {
  // stdout may be a protocol channel; diagnostics go to stderr.
  process.stderr.write(`project-brain: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
