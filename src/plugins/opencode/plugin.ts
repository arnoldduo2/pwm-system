import { createOpenCodeAdapter } from "./adapter.js";
import { createBrainService } from "../../service/brain-service.js";
import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";

export interface OpenCodeMCPConfig {
  type: "local";
  command: string[];
  cwd?: string;
  environment?: Record<string, string>;
}

export interface OpenCodeCtx {
  location: { directory: string };
  mcp: { transform(cb: (editor: MCPEditor) => void): Promise<unknown> };
  skill: { transform(cb: (editor: SkillEditor) => void): Promise<unknown> };
  session: {
    hook(name: string, cb: (rawInput: string) => unknown): Promise<{ dispose(): void }>;
  };
  event: {
    subscribe(opts: { types?: string[]; signal?: AbortSignal }): AsyncIterable<unknown>;
  };
}

export interface MCPEditor {
  set(name: string, config: OpenCodeMCPConfig): void;
  get(name: string): OpenCodeMCPConfig | undefined;
  list(): string[];
  update(name: string, config: OpenCodeMCPConfig): void;
  remove(name: string): void;
}

export interface SkillEditor {
  add(skill: {
    id: string;
    name: string;
    description?: string;
    path?: string;
    content: string;
  }): void;
  get(id: string): unknown;
  list(): string[];
  update(id: string, skill: unknown): void;
  remove(id: string): void;
}

export const OPENCODE_EVENTS = [
  "session.created",
  "prompt",
  "tool.execute.after",
  "permission.evaluate",
  "session.idle",
  "session.deleted",
] as const;

/** OpenCode events delivered through `ctx.session.hook` (the rest stream via `ctx.event.subscribe`). */
const HOOK_EVENTS = new Set(["prompt"]);

/** Longest a brain spawn may run before being killed. */
const SPAWN_TIMEOUT_MS = 5000;

interface ChildProcessLike {
  stdin: { write: (chunk: string) => boolean; end: () => void };
  stderr: { on: (event: string, listener: (chunk: Buffer) => void) => void };
  on: (event: string, listener: (...args: unknown[]) => void) => void;
  kill(signal?: string | number): void;
}

/**
 * Set up the Project Brain OpenCode plugin.
 *
 * Registers the `project-brain` MCP server, the Project Brain skill, and hooks for every
 * OpenCode lifecycle event. Returns a cleanup function, or a no-op cleanup when `brain.json` is
 * missing (degraded to MCP-only: MCP server and skill are still registered, no hooks).
 */
export async function setup(ctx: OpenCodeCtx): Promise<() => void> {
  const brainJsonPath = path.join(ctx.location.directory, "brain.json");
  let bundlePath: string | undefined;
  try {
    const parsed = JSON.parse(readFileSync(brainJsonPath, "utf8")) as {
      bundle?: unknown;
    };
    bundlePath = typeof parsed.bundle === "string" ? parsed.bundle : undefined;
  } catch {
    // degraded: no bundle, no hooks
  }

  // Always register the MCP server and skill (Level A baseline).
  void ctx.mcp.transform((editor) => {
    if (bundlePath) {
      editor.set("project-brain", {
        type: "local",
        command: ["node", bundlePath],
        cwd: ctx.location.directory,
        environment: { PROJECT_BRAIN_HOST: "opencode" },
      });
    }
  });

  const skillContent = readSkillContent(ctx.location.directory);
  void ctx.skill.transform((editor) => {
    editor.add({
      id: "project-brain",
      name: "Project Brain",
      description: "Project Brain memory layer",
      content: skillContent,
    });
  });

  if (!bundlePath) return () => undefined;

  const service = createBrainService({ env: process.env, home: os.homedir() });
  createOpenCodeAdapter(service, ctx.location.directory);

  const disposes: Array<() => void> = [];
  const abortController = new AbortController();
  const inFlight = new Map<string, { controller: AbortController; timer: NodeJS.Timeout }>();
  const bundle = bundlePath;

  function spawnHook(event: string, sessionId: string, rawInput: string): void {
    if (inFlight.has(sessionId)) return; // drop overlapping spawn for this session

    const controller = new AbortController();
    const child = spawn("node", [bundle, "hook", event, "--host", "opencode"], {
      cwd: ctx.location.directory,
      env: { ...process.env, PROJECT_BRAIN_HOST: "opencode" },
      stdio: ["pipe", "pipe", "pipe"],
      signal: controller.signal,
    }) as unknown as ChildProcessLike;

    const timer = setTimeout(() => {
      controller.abort();
      child.kill();
    }, SPAWN_TIMEOUT_MS);
    inFlight.set(sessionId, { controller, timer });

    child.stderr.on("data", (chunk: Buffer) => {
      console.error(`project-brain: ${chunk.toString("utf8").replace(/\n+$/, "")}`);
    });

    child.stdin.write(rawInput);
    child.stdin.end();

    child.on("close", () => {
      clearTimeout(timer);
      inFlight.delete(sessionId);
    });

    child.on("error", () => {
      clearTimeout(timer);
      inFlight.delete(sessionId);
    });
  }

  for (const event of OPENCODE_EVENTS) {
    if (HOOK_EVENTS.has(event)) {
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const { dispose } = await ctx.session.hook(event, (rawInput: string) => {
        const sessionId = extractSessionId(rawInput);
        spawnHook(event, sessionId, rawInput);
      });
      disposes.push(dispose);
    }
  }

  const streamEvents = OPENCODE_EVENTS.filter((e) => !HOOK_EVENTS.has(e));
  const stream = ctx.event.subscribe({
    types: streamEvents,
    signal: abortController.signal,
  });
  void (async () => {
    for await (const evt of stream) {
      const typed = evt as { type: string; session?: { id?: unknown } };
      const sessionId = extractSessionId(typed.session?.id);
      spawnHook(typed.type, sessionId, JSON.stringify(evt));
    }
  })();

  return () => {
    for (const dispose of disposes) dispose();
    abortController.abort();
    for (const { controller, timer } of inFlight.values()) {
      clearTimeout(timer);
      controller.abort();
    }
  };
}

function readSkillContent(directory: string): string {
  try {
    return readFileSync(path.join(directory, "SKILL.md"), "utf8");
  } catch {
    return "";
  }
}

function extractSessionId(raw: unknown): string {
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as { session?: { id?: unknown } };
      const id = parsed.session?.id;
      return typeof id === "string" ? id : "";
    } catch {
      return "";
    }
  }
  return "";
}
