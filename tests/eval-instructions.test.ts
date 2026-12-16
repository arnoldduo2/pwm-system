import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createMcpServer } from "../src/mcp/server.js";
import { renderCaptureAsk } from "../src/render/capture-ask.js";
import { cleanup, repoRoot, testBrain } from "./helpers.js";

/**
 * The eval gate for instructions (wave 5a): each rule in tests/fixtures/eval/instruction-rules.json
 * is still written where a model reads it, and every tool name an instruction uses is a tool the
 * server has. It checks that rules are written, not that a model follows them.
 */

interface Rule {
  readonly surface: string;
  readonly mustContain: string;
  readonly why: string;
}

const rulesFile = JSON.parse(
  fs.readFileSync(new URL("./fixtures/eval/instruction-rules.json", import.meta.url), "utf8"),
) as { notTools: string[]; rules: Rule[] };

/** Every instruction file of the plugin and of the other hosts. */
function instructionFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (e.name.endsWith(".md")) out.push(rel);
    }
  };
  for (const dir of ["plugin/skills", "plugin/commands", "plugin/agents"]) walk(dir);
  walk("src/plugins");
  return out.sort();
}

/** The server's tools with their descriptions, with every optional tool switched on. */
function serverTools(): Map<string, string> {
  const tools = new Map<string, string>();
  const proto = McpServer.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  const original = proto["registerTool"];
  if (original === undefined) throw new Error("McpServer has no registerTool");
  const spy = vi.spyOn(proto, "registerTool").mockImplementation(function (
    this: unknown,
    ...args: unknown[]
  ) {
    tools.set(args[0] as string, (args[1] as { description: string }).description);
    return original.apply(this, args);
  });
  try {
    const brain = testBrain();
    const approver = { ...brain.service, currentGrant: () => ({ role: "approver" as const }) };
    createMcpServer(approver as unknown as typeof brain.service, repoRoot, "eval", {
      chatApproval: true,
    });
  } finally {
    spy.mockRestore();
  }
  return tools;
}

const tools = serverTools();

/** Everything a model reads as instructions, by the name a rule gives it. */
const surfaces = new Map<string, string>([
  ...instructionFiles().map((file): [string, string] => [
    file,
    fs.readFileSync(path.join(repoRoot, file), "utf8"),
  ]),
  ["capture-ask", renderCaptureAsk([], { ownerWords: true })],
  ["capture-reminder", renderCaptureAsk([], { ownerWords: false })],
  ...[...tools].map(([name, description]): [string, string] => [`mcp:${name}`, description]),
]);

const flat = (text: string): string => text.replace(/\s+/g, " ");

/** What is wrong with the rules: a rule no longer written, or a set of rules that checks nothing. */
function broken(rules: readonly Rule[], read: ReadonlyMap<string, string>): string[] {
  if (rules.length === 0) return ["There are no rules."];
  return rules.flatMap((r) => {
    if (flat(r.mustContain).trim() === "" || r.why.trim() === "") {
      return [`${r.surface}: a rule says nothing`];
    }
    const text = read.get(r.surface);
    if (text === undefined) return [`${r.surface}: there is no such surface`];
    return flat(text).includes(flat(r.mustContain))
      ? []
      : [`${r.surface}: no longer says "${r.mustContain}"`];
  });
}

/** Words shaped like a tool name that the server does not have. */
function unknownTools(read: ReadonlyMap<string, string>): string[] {
  const known = new Set([...tools.keys(), ...rulesFile.notTools]);
  return [...read].flatMap(([surface, text]) =>
    [
      ...new Set(
        text.replace(/mcp__(?:[A-Za-z0-9-]|_(?!_))+__/g, "").match(/\b[a-z]+(?:_[a-z]+)+\b/g),
      ),
    ]
      .filter((word) => !known.has(word))
      .map((word) => `${surface}: ${word}`),
  );
}

afterAll(cleanup);

describe("the instructions", () => {
  it("still hold every rule", () => {
    expect(broken(rulesFile.rules, surfaces)).toEqual([]);
  });

  it("have a rule for every instruction file", () => {
    const ruled = new Set(rulesFile.rules.map((r) => r.surface));
    const files = instructionFiles();
    expect(files.length).toBeGreaterThanOrEqual(11);
    expect(files.filter((file) => !ruled.has(file))).toEqual([]);
  });

  it("name only tools the server has", () => {
    expect(tools.size).toBeGreaterThan(30);
    expect(unknownTools(surfaces)).toEqual([]);
  });
});

describe("the instruction check fails", () => {
  const first = rulesFile.rules[0] as Rule;

  it("when a rule is removed from its instruction", () => {
    const changed = new Map(surfaces);
    changed.set(
      first.surface,
      flat(changed.get(first.surface) ?? "").replace(first.mustContain, ""),
    );
    expect(broken(rulesFile.rules, changed)).toEqual([
      `${first.surface}: no longer says "${first.mustContain}"`,
    ]);
  });

  it("when the file or the tool a rule reads is gone", () => {
    const changed = new Map(surfaces);
    changed.delete(first.surface);
    expect(broken([first], changed)).toEqual([`${first.surface}: there is no such surface`]);
  });

  it("when there is nothing to check", () => {
    expect(broken([], surfaces)).toEqual(["There are no rules."]);
    expect(broken([{ ...first, mustContain: " " }], surfaces)).not.toEqual([]);
  });

  it("when an instruction names a tool that is not there", () => {
    const planted = new Map([["x", "Call mcp__plugin_project-brain_project-brain__get_contxt."]]);
    expect(unknownTools(planted)).toEqual(["x: get_contxt"]);
  });
});
