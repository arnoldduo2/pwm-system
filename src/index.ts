import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { runCli, type CliIo } from "./cli/main.js";
import { killTreeArgs, makeRunner, type RunCommand } from "./install/claude-code.js";
import { createMcpServer, endOnSignals } from "./mcp/server.js";
import { refuseCurrentFolderSearch, spawnProgram } from "./config/executables.js";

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

const io: CliIo = {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  readStdin,
  startMcp: async (service, cwd, options) => {
    const server = createMcpServer(service, cwd, undefined, options);
    endOnSignals(server, process, () => process.exit(0));
    await server.connect(new StdioServerTransport());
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
