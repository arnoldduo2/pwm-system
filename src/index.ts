import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { runCli, type CliIo } from "./cli/main.js";
import { createMcpServer } from "./mcp/server.js";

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

const self = fileURLToPath(import.meta.url);

const io: CliIo = {
  out: (text) => process.stdout.write(`${text}\n`),
  err: (text) => process.stderr.write(`${text}\n`),
  readStdin,
  startMcp: async (service, cwd) => {
    await createMcpServer(service, cwd).connect(new StdioServerTransport());
  },
  env: process.env,
  cwd: process.cwd(),
  moduleDir: path.dirname(self),
  bundlePath: self,
  home: os.homedir(),
  appData: process.env["APPDATA"] ?? path.join(os.homedir(), "AppData", "Roaming"),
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
