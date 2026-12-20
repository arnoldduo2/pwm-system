import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLI_COMMANDS, runCli, type CliIo } from "../src/cli/main.js";
import { createMcpServer } from "../src/mcp/server.js";
import { createBrainService, type BrainService } from "../src/service/brain-service.js";
import { cleanup, fixturesDir, repoRoot, tmpDir } from "./helpers.js";

// No bypass (Phase 4, slice 4.1.4; interfaces note, section C). Two parts, and both fail on a
// violation: a static rule that transport code imports nothing that reaches the store except
// through the service, and a behavioural check that every MCP tool and every CLI command is wired
// to the service.

/** Every service call, by method name, and the setup functions that sit beside the service. */
const recorder = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock("../src/service/brain-service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/service/brain-service.js")>();
  const record = (service: BrainService): BrainService =>
    new Proxy(service, {
      get(target, name, receiver) {
        const value: unknown = Reflect.get(target, name, receiver);
        if (typeof value !== "function" || typeof name !== "string") return value;
        return (...args: unknown[]) => {
          recorder.calls.push(name);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  return {
    ...actual,
    createBrainService: (options: Parameters<typeof actual.createBrainService>[0]) =>
      record(actual.createBrainService(options)),
    probeStore: (...args: Parameters<typeof actual.probeStore>) => {
      recorder.calls.push("probeStore");
      return actual.probeStore(...args);
    },
    initStore: (...args: Parameters<typeof actual.initStore>) => {
      recorder.calls.push("initStore");
      return actual.initStore(...args);
    },
    diagnoseStore: (...args: Parameters<typeof actual.diagnoseStore>) => {
      recorder.calls.push("diagnoseStore");
      return actual.diagnoseStore(...args);
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
});

// --- Part 1: the static import rule ----------------------------------------------------------

/**
 * The transport and install code the rule covers, and the folders transport code may import
 * from without the service (render, domain, config): a re-export there from the store, learning
 * or the ledger would otherwise be a way round the rule. Tests beside the code are not covered.
 */
const COVERED = [
  "src/mcp",
  "src/cli",
  "src/plugins",
  "src/install",
  "src/index.ts",
  "src/ui",
  "src/render",
  "src/domain",
  "src/config",
];

/** Every script TypeScript or Node would load, tests excepted. */
function isCoveredSource(name: string): boolean {
  return /\.(ts|mts|cts|js|mjs|cjs)$/.test(name) && !/\.test\.[mc]?[tj]s$/.test(name);
}

/** What transport code may import for its values, each with why. */
const ALLOWED: readonly { readonly prefix: string; readonly why: string }[] = [
  { prefix: "src/service/", why: "the one application boundary" },
  { prefix: "src/render/", why: "turns service results into text" },
  { prefix: "src/domain/", why: "types and enum constants" },
  { prefix: "src/config/", why: "limits and where the store is" },
  { prefix: "src/install/", why: "host configs, setup planning; covered by this rule itself" },
  { prefix: "src/plugins/", why: "adapters; covered by this rule itself" },
  { prefix: "src/mcp/", why: "transport; covered by this rule itself" },
  { prefix: "src/cli/", why: "transport; covered by this rule itself" },
  { prefix: "src/sessions/validate.ts", why: "enum constants for tool schemas" },
  { prefix: "src/safety/hash.ts", why: "sha256 of host config files" },
  { prefix: "src/observer/profile.ts", why: "edits a shell profile file; no store access" },
  { prefix: "src/observer/shell-snippets.ts", why: "the text of the shell block; no store access" },
  { prefix: "src/observer/spool-files.ts", why: "the spool and roots files; no store access" },
  { prefix: "src/retrieval/tokens.ts", why: "characters / 4; no store access" },
  { prefix: "src/ui/lock.ts", why: "the one-server lock file and its errors; no store access" },
  {
    prefix: "src/ui/announce.ts",
    why: "the terminal lines about browser connections; no store access",
  },
  { prefix: "src/ui/static.ts", why: "the page's files and headers; its missing-files error" },
  {
    prefix: "src/ui/server.ts",
    why: "the local web page's server: it reads the store on its own read-only handle, through the read functions named in UI_READS, and every change it makes goes through the service's owner methods in changes.ts",
  },
];

/**
 * What `src/ui` may take, by name, from modules transport code may not import: the functions it
 * reads the store with. A write function (createEntry, reviseEntry, decide, ...) is not here, so
 * a direct write added to `src/ui` fails the rule below; changes go through the service.
 */
const UI_READS: Readonly<Record<string, readonly string[]>> = {
  "src/storage/store.ts": [
    "NOT_FORGOTTEN_SQL",
    "NotFoundError",
    "StaleWriteError",
    "artifactVersions",
    "countArtifacts",
    "ftsMatch",
    "getArtifact",
    "getEntry",
    "getProject",
    "isForgotten",
    "revisionHistory",
  ],
  "src/storage/learn-write.ts": ["unconfirmedIds"],
  "src/storage/links.ts": ["variantLinks"],
  "src/learning/review.ts": ["countOpenItems", "getItemRow"],
  "src/learning/proposals.ts": ["countOpenProposals", "getProposal", "undoRefusal"],
  "src/learning/board.ts": ["noticesFor"],
  "src/learning/feedback.ts": ["AlreadyMarkedError"],
  "src/sessions/ledger.ts": [
    "checkpointsOf",
    "countSessionRecords",
    "getSessionRecord",
    "recordsOfSession",
    "getSession",
  ],
  "src/artifacts/artifacts.ts": ["readArtifact"],
  "src/memory/decisions.ts": ["decisionOf"],
  "src/memory/skills.ts": ["skillRecordOf"],
  "src/memory/records.ts": ["openDisputesOf"],
  "src/memory/aging.ts": ["predecessorsOf"],
  "src/memory/link-warnings.ts": ["linkWarning"],
  "src/safety/text.ts": ["PayloadRefusedError", "plain"],
};

/** The one file in `src/ui` that opens the store directly, and only to read it. */
const UI_OPENS_STORE = "src/ui/read-db.ts";

/** Never, from transport code. Checked before the allowed list. */
const FORBIDDEN: readonly { readonly prefix: string; readonly why: string }[] = [
  { prefix: "src/storage/", why: "the store itself" },
  { prefix: "src/learning/", why: "learning rules that write the store" },
  { prefix: "src/sessions/ledger.ts", why: "session rows" },
  { prefix: "src/sessions/delta.ts", why: "session queries" },
  { prefix: "src/retrieval/resolve.ts", why: "retrieval reads the store" },
  { prefix: "src/retrieval/task-frame.ts", why: "retrieval internals" },
  { prefix: "src/artifacts/", why: "artifact tracking writes the store" },
  { prefix: "node:sqlite", why: "opening the store directly" },
];

function coveredFiles(): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    const abs = path.join(repoRoot, rel);
    if (fs.statSync(abs).isFile()) {
      out.push(rel);
      return;
    }
    for (const name of fs.readdirSync(abs)) walk(path.posix.join(rel, name));
  };
  for (const root of COVERED) walk(root);
  return out.filter(isCoveredSource);
}

/** Specifiers that stand for a loader the rule cannot follow. */
const COMPUTED = "<computed>";
const CREATE_REQUIRE = "<createRequire>";

/** The string a call's first argument names, or COMPUTED. */
function firstArg(node: ts.CallExpression): string | null {
  const [arg] = node.arguments;
  if (arg === undefined) return null;
  return ts.isStringLiteralLike(arg) ? arg.text : COMPUTED;
}

/** `process.getBuiltinModule(...)`, `module.require(...)`: a property call on a named object. */
function isPropertyCall(node: ts.CallExpression, object: string, property: string): boolean {
  const callee = node.expression;
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === object &&
    callee.name.text === property
  );
}

function isCreateRequire(node: ts.Expression): boolean {
  return (
    ts.isCallExpression(node) &&
    ((ts.isIdentifier(node.expression) && node.expression.text === "createRequire") ||
      (ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "createRequire"))
  );
}

interface ValueImport {
  readonly file: string;
  readonly specifier: string;
  /** Repo-relative target for a relative import, or the bare specifier. */
  readonly target: string;
  /** The value names taken from it; `*` for a namespace, a default or a loader. */
  readonly names: readonly string[];
}

/** Static imports and re-exports that carry values, dynamic import() and require(). */
function valueImports(file: string, source: string): ValueImport[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: { specifier: string; names: string[] }[] = [];
  const add = (specifier: string, names: string[] = ["*"]) => found.push({ specifier, names });
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const typeOnly =
        clause !== undefined &&
        (clause.phaseModifier === ts.SyntaxKind.TypeKeyword ||
          (clause.name === undefined &&
            clause.namedBindings !== undefined &&
            ts.isNamedImports(clause.namedBindings) &&
            clause.namedBindings.elements.length > 0 &&
            clause.namedBindings.elements.every((e) => e.isTypeOnly)));
      if (!typeOnly) {
        const names: string[] = [];
        if (clause?.name !== undefined) names.push("*");
        const bound = clause?.namedBindings;
        if (bound !== undefined && ts.isNamespaceImport(bound)) names.push("*");
        if (bound !== undefined && ts.isNamedImports(bound)) {
          for (const e of bound.elements) {
            if (!e.isTypeOnly) names.push((e.propertyName ?? e.name).text);
          }
        }
        // A side-effect import takes no name but still runs the module.
        add(node.moduleSpecifier.text, names.length === 0 ? ["*"] : names);
      }
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      !node.isTypeOnly
    ) {
      const exported = node.exportClause;
      add(
        node.moduleSpecifier.text,
        exported !== undefined && ts.isNamedExports(exported)
          ? exported.elements
              .filter((e) => !e.isTypeOnly)
              .map((e) => (e.propertyName ?? e.name).text)
          : ["*"],
      );
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      // import x = require("...")
      const ref = node.moduleReference.expression;
      add(ts.isStringLiteralLike(ref) ? ref.text : COMPUTED);
    } else if (ts.isCallExpression(node)) {
      const isDynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      const loader =
        isDynamic ||
        isRequire ||
        isPropertyCall(node, "process", "getBuiltinModule") ||
        isPropertyCall(node, "module", "require") ||
        // createRequire(import.meta.url)("...")
        isCreateRequire(node.expression);
      const spec = firstArg(node);
      if (loader && spec !== null) add(spec);
      // A require made by createRequire can be called anywhere later, so making one is
      // itself refused: nothing it loads could be checked.
      if (isCreateRequire(node)) add(CREATE_REQUIRE);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found.map(({ specifier, names }) => {
    if (!specifier.startsWith(".")) return { file, specifier, target: specifier, names };
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
    return { file, specifier, target: sourceOf(resolved), names };
  });
}

/** The source file an emitted specifier stands for: .js to .ts, .mjs to .mts, .cjs to .cts. */
function sourceOf(file: string): string {
  for (const [emitted, source] of [
    [".mjs", ".mts"],
    [".cjs", ".cts"],
    [".js", ".ts"],
  ] as const) {
    if (file.endsWith(emitted)) return file.slice(0, -emitted.length) + source;
  }
  return file;
}

/**
 * What the rule says of an import made by `src/ui`: null when it is one of the named reads (or the
 * read-only store handle), a reason when it takes a name that is not a named read (or is a
 * forbidden module that has no named reads), undefined when the general rule decides.
 */
function uiViolation(imp: ValueImport): string | null | undefined {
  if (imp.target === "node:sqlite") {
    return imp.file === UI_OPENS_STORE ? null : "forbidden: opening the store directly";
  }
  // Inside src/ui any file may use another; what other transport code may take is ALLOWED's list
  // (not read-db.ts, which opens the store).
  if (imp.target.startsWith("src/ui/")) return null;
  const reads = UI_READS[imp.target];
  if (reads !== undefined) {
    const extra = imp.names.filter((n) => !reads.includes(n));
    return extra.length === 0
      ? null
      : `forbidden: src/ui may only read from ${imp.target}; "${extra.join(", ")}" is not a named read`;
  }
  const forbidden = FORBIDDEN.find((rule) => imp.target.startsWith(rule.prefix));
  return forbidden === undefined ? undefined : `forbidden: ${forbidden.why}`;
}

/** Why an import breaks the rule, or null when it is fine. */
function violation(imp: ValueImport): string | null {
  if (imp.file.startsWith("src/ui/")) {
    const ui = uiViolation(imp);
    if (ui !== undefined) return ui;
  }
  const forbidden = FORBIDDEN.find((rule) => imp.target.startsWith(rule.prefix));
  if (forbidden !== undefined) return `forbidden: ${forbidden.why}`;
  if (imp.target === COMPUTED) return "a computed import cannot be checked";
  if (imp.target === CREATE_REQUIRE) return "createRequire makes a require that cannot be checked";
  // node:sqlite has no unprefixed form, but a loader may be handed one; refuse both.
  if (imp.target === "sqlite") return "forbidden: opening the store directly";
  if (imp.target.startsWith("src/")) {
    return ALLOWED.some((rule) => imp.target.startsWith(rule.prefix))
      ? null
      : "not on the allowed list";
  }
  // npm packages and node: built-ins (node:sqlite is forbidden above).
  return null;
}

describe("no bypass: the static import rule", () => {
  it("no transport or install file imports the store, learning, retrieval or node:sqlite", () => {
    const files = coveredFiles();
    expect(files).toContain("src/mcp/server.ts");
    expect(files).toContain("src/install/setup.ts");
    const problems: string[] = [];
    for (const file of files) {
      const source = fs.readFileSync(path.join(repoRoot, file), "utf8");
      for (const imp of valueImports(file, source)) {
        const why = violation(imp);
        if (why !== null) problems.push(`${file} imports "${imp.specifier}" (${why})`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("catches every way of importing, and lets type-only imports through", () => {
    const file = "src/mcp/server.ts";
    const bad = [
      'import { openDb } from "../storage/db.js";',
      'import * as store from "../storage/store.js";',
      'export { addCheckpoint } from "../sessions/ledger.js";',
      'const m = await import("../learning/proposals.js");',
      'const s = require("node:sqlite");',
      'import { DatabaseSync } from "node:sqlite";',
      'import { resolveContext } from "../retrieval/resolve.js";',
      "const x = await import(name);",
      // S8: loaders that are not import or require.
      'const s = process.getBuiltinModule("node:sqlite");',
      "const g = process.getBuiltinModule(name);",
      'const db = createRequire(import.meta.url)("node:sqlite");',
      'const db = createRequire(import.meta.url)("../storage/db.js");',
      "const r = createRequire(import.meta.url);",
      "const r = mod.createRequire(import.meta.url);",
      'const s = module.require("node:sqlite");',
      'const s = module.require("../learning/proposals.js");',
      'import store = require("../storage/store.js");',
      'import { openDb } from "../storage/db.mjs";',
      'const c = require("../storage/db.cjs");',
    ];
    for (const line of bad) {
      const problems = valueImports(file, line).map(violation);
      expect(
        problems.some((p) => p !== null),
        line,
      ).toBe(true);
    }
    const typeOnly = [
      'import type { BrainDb } from "../storage/db.js";',
      'import { type BrainDb } from "../storage/db.js";',
      'export type { SessionInfo } from "../sessions/ledger.js";',
    ];
    for (const line of typeOnly) expect(valueImports(file, line), line).toEqual([]);
    const fine = [
      'import { createBrainService } from "../service/brain-service.js";',
      'import { McpServer } from "@modelcontextprotocol/server";',
      'import fs from "node:fs";',
    ];
    for (const line of fine) {
      expect(valueImports(file, line).map(violation), line).toEqual([null]);
    }
    // An ordinary built-in through getBuiltinModule is still fine.
    expect(
      valueImports(file, 'const f = process.getBuiltinModule("node:fs");').map(violation),
    ).toEqual([null]);
  });

  it("S8: render, domain and config are covered, so a re-export there cannot launder the store", () => {
    const files = coveredFiles();
    expect(files).toContain("src/render/pack-text.ts");
    expect(files).toContain("src/domain/pack.ts");
    expect(files).toContain("src/config/store-path.ts");
    for (const [file, line] of [
      ["src/config/x.ts", 'export { openDb } from "../storage/db.js";'],
      ["src/render/x.ts", 'export * from "../learning/proposals.js";'],
      ["src/domain/x.ts", 'export { addCheckpoint as add } from "../sessions/ledger.js";'],
      ["src/config/x.mts", 'export * as store from "../storage/store.mjs";'],
    ] as const) {
      expect(
        valueImports(file, line)
          .map(violation)
          .some((p) => p?.startsWith("forbidden") === true),
        `${file}: ${line}`,
      ).toBe(true);
    }
  });

  it("the web page's server may read the store by name, and a direct write fails the rule", () => {
    const files = coveredFiles();
    expect(files).toContain("src/ui/changes.ts");
    expect(files).toContain("src/ui/queries/review.ts");
    const bad: [string, string][] = [
      ["src/ui/changes.ts", 'import { reviseEntry } from "../storage/store.js";'],
      [
        "src/ui/queries/entries.ts",
        'import { createEntry, getEntry } from "../../storage/store.js";',
      ],
      ["src/ui/queries/graph.ts", 'import * as store from "../../storage/store.js";'],
      ["src/ui/changes.ts", 'import { decide } from "../learning/proposals.js";'],
      ["src/ui/changes.ts", 'export { archiveEntry } from "../storage/store.js";'],
      ["src/ui/changes.ts", 'import { openDb } from "../storage/db.js";'],
      ["src/ui/changes.ts", 'import { DatabaseSync } from "node:sqlite";'],
      ["src/ui/changes.ts", 'import { addCheckpoint } from "../sessions/ledger.js";'],
      ["src/ui/queries/tree.ts", 'const m = await import("../../storage/store.js");'],
      ["src/index.ts", 'import { openReadOnly } from "./ui/read-db.js";'],
      ["src/cli/main.ts", 'import { openReadOnly } from "../ui/read-db.js";'],
    ];
    for (const [file, line] of bad) {
      expect(
        valueImports(file, line)
          .map(violation)
          .some((p) => p !== null),
        `${file}: ${line}`,
      ).toBe(true);
    }
    const fine: [string, string][] = [
      [
        "src/ui/changes.ts",
        'import { NotFoundError, getEntry, type OwnerCall } from "../storage/store.js";',
      ],
      ["src/ui/queries/entries.ts", 'import { getEntry } from "../../storage/store.js";'],
      ["src/ui/read-db.ts", 'import { DatabaseSync } from "node:sqlite";'],
      ["src/ui/changes.ts", 'import { sha256 } from "../safety/hash.js";'],
      ["src/index.ts", 'import { startUiServer } from "./ui/server.js";'],
      ["src/ui/changes.ts", 'import { labelledProposal } from "./queries/review.js";'],
    ];
    for (const [file, line] of fine) {
      expect(valueImports(file, line).map(violation), `${file}: ${line}`).toEqual([null]);
    }
  });

  it("S8: .mts, .cts and .js files are scanned; tests are not", () => {
    for (const name of ["a.ts", "a.mts", "a.cts", "a.js", "a.mjs", "a.cjs"]) {
      expect(isCoveredSource(`src/mcp/${name}`), name).toBe(true);
    }
    for (const name of ["a.test.ts", "a.test.mts", "a.test.js", "a.md", "a.json"]) {
      expect(isCoveredSource(`src/mcp/${name}`), name).toBe(false);
    }
  });
});

// --- Part 2: every entry point reaches the service -------------------------------------------

type Handler = (args: Record<string, unknown>, extra?: unknown) => unknown;

/** One row per MCP tool. A tool without a row fails the test, so nothing is added uncovered. */
const TOOL_ROWS: Readonly<Record<string, Record<string, unknown>>> = {
  register_session: {},
  get_context: { task: "add a migration" },
  continue_context: { handle: "aaaaaaaaaaaaaaaaaaaa", task: "add a migration", revision: 0 },
  search_memory: { query: "migration" },
  get_entry: { id: "e1" },
  get_revision_history: { id: "e1" },
  find_project: { query: "" },
  list_artifacts: {},
  get_artifact: { id: "a1" },
  track_artifact: { path: "plan.md" },
  report_checkpoint: { kind: "start", summary: "Starting." },
  save_session_record: { title: "Work" },
  report_task_outcome: { task: "Work", outcome: "done-from-pack" },
  note_activity: { topic: "sqlite", asked: "How WAL works." },
  list_sessions: {},
  get_session: { id: "ses-1" },
  submit_proposal: { text: "A fact.", reason: "Seen.", sourceClass: "observed", type: "fact" },
  submit_finding: { text: "A fact.", reason: "Seen." },
  propose_decision: { text: "A decision.", reason: "Said." },
  get_constraints: { task: "add a migration" },
  request_handoff: { command: "netsh x", reason: "Needs rights." },
  list_handoffs: {},
  park_handoff: { id: 1, note: "Later." },
  check_action: { command: "ls" },
  get_class_card: {},
  verify_finding: { proposalId: 1, evidence: { kind: "tool", pointer: "ran it" } },
  report_skill_outcome: { entryId: "e1", outcome: "success" },
  mark_entry: { entryId: "e1", kind: "helpful" },
  report_signal: { entryId: "e1", signal: "unhelpful" },
  record_learning: {
    items: [
      { type: "fact", text: "A fact.", triggers: ["x"], source: "observed", basis: "own-action" },
    ],
  },
  submit_decision_batch: {
    decisions: [{ text: "A decision.", rationale: "Why.", triggers: ["x"] }],
  },
  get_index: {},
  withdraw_proposal: { id: 1 },
  approve_proposal: { id: 1 },
  reject_proposal: { id: 1 },
  resolve_conflict: { id: 1, outcome: "reject" },
  list_review_queue: {},
  get_review_item: { id: 1 },
  assess_item: { itemId: 1, verdict: "escalate", reasoning: "Not sure." },
  decide_proposal: { id: 1, action: "reject", reasoning: "Not sure." },
  brain_status: {},
};

interface CliRow {
  readonly argv: readonly string[];
  readonly interactive?: boolean;
  readonly stdin?: string;
  /** The answer the owner types to every question, for a command that asks one line at a time. */
  readonly answer?: string;
  /** Service methods (or setup's store functions) that must be among the calls. */
  readonly expects?: readonly string[];
  /**
   * Run as after `brain setup`: a temp home whose config file names the store (no
   * PROJECT_BRAIN_HOME), from inside this source checkout.
   */
  readonly configured?: boolean;
}

/** What the io's `run` records: only the claude-code branch of install/uninstall runs anything. */
const RUN_CALL = "io.run";

/**
 * Commands, or forms of a command, that touch no store, with the reason. A command may be here
 * and in the rows too, when only some of its forms are exempt.
 */
const CLI_EXEMPT: Readonly<Record<string, string>> = {
  help: "prints the usage text only",
  hosts: "prints the host registry only",
  observe:
    "edits a shell profile and reads the spool folder only, at a terminal after a typed yes; never opens the store",
  allowlist: "reads and tests paths against the hand-edited allowlist file; never opens the store",
  install:
    "json-merge and printed forms: edit a host's config file only (shown, then --yes); the claude-code form has rows",
  uninstall:
    "json-merge and printed forms: restore a host's config file only; the claude-code form has rows",
  ui: "owner at a terminal only; starts a local server that reads the store on a read-only handle; every change it makes goes through the service's owner methods (src/ui/changes.ts), each confirmed by the owner, and is checked by the static rule above",
};

function cliRows(dir: string): Readonly<Record<string, readonly CliRow[]>> {
  const seed = path.join(dir, "seed.json");
  fs.writeFileSync(seed, JSON.stringify({ version: 1 }));
  const answers = path.join(dir, "answers.json");
  fs.writeFileSync(
    answers,
    JSON.stringify({
      version: 1,
      projectRoots: [],
      allowlist: { roots: [], shell: false, transcripts: true },
      facts: [],
    }),
  );
  const folder = tmpDir("pb-nobypass-proj-");
  const hookInput = JSON.stringify({ session_id: "s1", cwd: dir, prompt: "add a migration" });
  return {
    hook: [
      { argv: ["hook", "session-start"], stdin: hookInput, expects: ["enabled", "status"] },
      // isSetUp: the hooks after session start stay silent when nothing is set up.
      {
        argv: ["hook", "user-prompt-submit"],
        stdin: hookInput,
        expects: ["isSetUp", "getContext"],
      },
      {
        argv: ["hook", "pre-tool-check"],
        stdin: JSON.stringify({ cwd: dir, tool_name: "Bash", tool_input: { command: "ls" } }),
        expects: ["isSetUp", "checkAction"],
      },
    ],
    mcp: [{ argv: ["mcp"], expects: ["currentGrant"] }],
    setup: [
      // Without a terminal: a fresh store, created and probed through the service functions.
      {
        argv: ["setup", "--store", path.join(dir, "fresh-store"), "--yes"],
        interactive: false,
        expects: ["probeStore", "initStore"],
      },
    ],
    status: [{ argv: ["status"], expects: ["status"] }],
    // Read-only: the store is looked at through diagnoseStore, never through read or write.
    doctor: [{ argv: ["doctor"], expects: ["diagnoseStore"] }],
    // Its own fresh temp store, built and queried through the service.
    benchmark: [
      { argv: ["benchmark", "--fixtures", fixturesDir], expects: ["seed", "getContext"] },
    ],
    context: [{ argv: ["context", "add a migration"], expects: ["getContext"] }],
    constraints: [{ argv: ["constraints", "add a migration"], expects: ["getConstraints"] }],
    check: [{ argv: ["check", "ls"], expects: ["checkAction"] }],
    handoff: [
      { argv: ["handoff"], expects: ["listHandoffs"] },
      { argv: ["handoff", "done", "1"], expects: ["ownerSetHandoff"] },
      { argv: ["handoff", "park", "1"], interactive: false, expects: ["parkHandoff"] },
    ],
    skill: [
      { argv: ["skill", "e1"], expects: ["getEntry"] },
      { argv: ["skill", "outcome", "e1", "success"], expects: ["ownerSkillOutcome"] },
      { argv: ["skill", "note", "e1", "Run it at night."], expects: ["ownerSkillNote"] },
    ],
    card: [{ argv: ["card"], expects: ["classCard"] }],
    decisions: [{ argv: ["decisions"], expects: ["decisions"] }],
    reverse: [{ argv: ["reverse", "e1", "--reason", "No longer."], expects: ["reverseDecision"] }],
    board: [{ argv: ["board"], expects: ["board"] }],
    verify: [{ argv: ["verify", "1", "--evidence", "file:a.ts"], expects: ["ownerVerifyFinding"] }],
    search: [{ argv: ["search", "migration"], expects: ["searchMemory"] }],
    entry: [{ argv: ["entry", "e1"], expects: ["getEntry"] }],
    history: [{ argv: ["history", "e1"], expects: ["getRevisionHistory"] }],
    find: [{ argv: ["find", "shop"], expects: ["findProject"] }],
    projects: [{ argv: ["projects"], expects: ["listProjects"] }],
    pilot: [{ argv: ["pilot", "report", "--project", "p"], expects: ["pilotReport"] }],
    trace: [
      { argv: ["trace", "list"], expects: ["listTraces"] },
      { argv: ["trace", "show", "tr-000000000000"], expects: ["showTrace"] },
    ],
    capture: [{ argv: ["capture", "report"], expects: ["captureReport"] }],
    files: [
      { argv: ["files", "--project", "p"], expects: ["listMemoryFiles"] },
      { argv: ["files", "exclude", "notes.md"], expects: ["setMemoryOverride"] },
    ],
    project: [
      { argv: ["project", "add", folder, "--id", "p", "--name", "P"], expects: ["saveProject"] },
      { argv: ["project", "remove", "p"], expects: ["previewRemoveProject"] },
      { argv: ["project", "stack", "p", "SQLite"], expects: ["setProjectStack"] },
    ],
    seed: [{ argv: ["seed", seed], expects: ["seed"] }],
    track: [{ argv: ["track", "plan.md"], expects: ["trackArtifact"] }],
    artifacts: [{ argv: ["artifacts"], expects: ["listArtifacts"] }],
    artifact: [{ argv: ["artifact", "a1"], expects: ["getArtifact"] }],
    sessions: [{ argv: ["sessions"], expects: ["listSessions"] }],
    session: [
      { argv: ["session", "ses-1"], expects: ["getSession"] },
      { argv: ["session", "delete", "ses-1", "--yes"], expects: ["deleteSession"] },
    ],
    scan: [{ argv: ["scan"], expects: ["scanArtifacts"] }],
    export: [{ argv: ["export"], expects: ["exportMarkdown"] }],
    review: [{ argv: ["review"], expects: ["ownerQueue"] }],
    close: [{ argv: ["close", "1", "restored"], expects: ["describeItem"] }],
    why: [{ argv: ["why", "e1"], expects: ["why"] }],
    archive: [{ argv: ["archive", "e1"], expects: ["archiveEntry"] }],
    depends: [{ argv: ["depends", "e1", "e2"], expects: ["addDependency"] }],
    reinstate: [{ argv: ["reinstate", "e1"], expects: ["reinstate"] }],
    aging: [{ argv: ["aging"], expects: ["agingPreview"] }],
    learned: [{ argv: ["learned"], expects: ["learnedWrites"] }],
    bootstrap: [{ argv: ["bootstrap", "apply", answers], answer: "n", expects: ["listProjects"] }],
    dispute: [{ argv: ["dispute", "e1", "e2"], expects: ["openDispute"] }],
    confirm: [{ argv: ["confirm", "e1"], expects: ["ownerSignal"] }],
    index: [{ argv: ["index"], expects: ["getIndex"] }],
    contradict: [{ argv: ["contradict", "e1"], expects: ["ownerSignal"] }],
    settle: [{ argv: ["settle", "e1", "e2"], expects: ["settleDispute"] }],
    forget: [{ argv: ["forget", "e1"], expects: ["forgetEntry"] }],
    backup: [{ argv: ["backup"], expects: ["backup"] }],
    approve: [{ argv: ["approve", "1"], expects: ["describeProposal"] }],
    reject: [{ argv: ["reject", "1"], expects: ["describeProposal"] }],
    undo: [{ argv: ["undo", "1"], expects: ["ownerUndo"] }],
    mark: [{ argv: ["mark", "e1", "helpful"], expects: ["ownerMark"] }],
    import: [{ argv: ["import", path.join(dir, "missing.md")], expects: ["importMarkdown"] }],
    promote: [
      { argv: ["promote", "rec-1", "0", "--trigger", "a phrase"], expects: ["promoteRecord"] },
    ],
    grant: [{ argv: ["grant", "reviewer", "bob"], expects: ["createGrant"] }],
    grants: [{ argv: ["grants"], expects: ["listGrants"] }],
    revoke: [{ argv: ["revoke", "bob"], expects: ["revokeGrant"] }],
    // The store precondition is read through the service, from a home set up through the
    // config file, so the claude-code branch is really reached: it looks for claude through
    // io.run, which only that branch calls. The stub never lets anything succeed.
    install: [
      {
        argv: ["install", "--host", "claude-code"],
        configured: true,
        expects: ["status", RUN_CALL],
      },
    ],
    uninstall: [
      {
        argv: ["uninstall", "--host", "claude-code"],
        configured: true,
        expects: ["status", RUN_CALL],
      },
    ],
  };
}

/** A temp home after `brain setup --store <dir> --yes`. */
async function configuredHome(dir: string): Promise<string> {
  const home = tmpDir("pb-nobypass-home-");
  const setupIo = { ...io(dir, { argv: [] }, home), env: {}, interactive: false };
  expect(await runCli(["setup", "--store", path.join(home, "pb-store"), "--yes"], setupIo)).toBe(0);
  return home;
}

function io(dir: string, row: CliRow, home = tmpDir("pb-nobypass-home-")): CliIo {
  return {
    out: () => undefined,
    err: () => undefined,
    readStdin: () => Promise.resolve(row.stdin ?? "{}"),
    startMcp: (service, cwd, options) => {
      createMcpServer(service, cwd, "nobypass", options);
      return Promise.resolve();
    },
    // The owner at a terminal says yes, so each command gets as far as it can.
    confirm: () => Promise.resolve(true),
    ...(row.answer === undefined ? {} : { ask: () => Promise.resolve(row.answer ?? "") }),
    interactive: row.interactive ?? true,
    env: { PROJECT_BRAIN_HOME: path.join(dir, "store") },
    cwd: dir,
    // Outside any source checkout, so setup sees no dev store.
    moduleDir: tmpDir("pb-nobypass-module-"),
    bundlePath: path.join(dir, "brain.mjs"),
    home,
    appData: path.join(home, "AppData", "Roaming"),
    localAppData: path.join(home, "AppData", "Local"),
    // Nothing is ever really run from here.
    run: () => {
      recorder.calls.push(RUN_CALL);
      return { code: 1, stdout: "", stderr: "stubbed" };
    },
  };
}

describe("no bypass: every entry point is wired to the service", () => {
  it("every MCP tool, in every variant, calls the service", async () => {
    const dir = tmpDir("pb-nobypass-");
    const store = path.join(dir, "store");
    const owner = createBrainService({ env: {}, storeFlag: store, home: dir });
    const { token } = owner.createGrant({ role: "approver", name: "nobypass" });
    const service = createBrainService({
      env: { PROJECT_BRAIN_GRANT: token },
      storeFlag: store,
      home: dir,
    });

    const tools = new Map<string, Handler>();
    const proto = McpServer.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    const original = proto["registerTool"];
    if (original === undefined) throw new Error("McpServer has no registerTool");
    vi.spyOn(proto, "registerTool").mockImplementation(function (this: unknown, ...args) {
      tools.set(args[0] as string, args[2] as Handler);
      return original.apply(this, args);
    });
    // Chat approval and an approver grant, so every tool there is gets registered.
    createMcpServer(service, dir, "nobypass", { chatApproval: true, host: "claude-code" });

    expect([...tools.keys()].sort()).toEqual(Object.keys(TOOL_ROWS).sort());
    for (const [name, handler] of tools) {
      recorder.calls.length = 0;
      await handler(TOOL_ROWS[name] ?? {}, {});
      expect(recorder.calls.length, `${name} called no service method`).toBeGreaterThan(0);
    }
  });

  it("every CLI command has a row or a stated exemption, and each row calls the service", async () => {
    const dir = tmpDir("pb-nobypass-");
    const rows = cliRows(dir);
    const named = [...new Set([...Object.keys(rows), ...Object.keys(CLI_EXEMPT)])].sort();
    expect(named).toEqual([...CLI_COMMANDS].sort());

    for (const [command, list] of Object.entries(rows)) {
      for (const row of list) {
        const rowIo =
          row.configured === true
            ? {
                ...io(dir, row, await configuredHome(dir)),
                env: {},
                moduleDir: path.join(repoRoot, "src", "cli"),
              }
            : io(dir, row);
        recorder.calls.length = 0;
        await runCli(row.argv, rowIo);
        const label = row.argv.join(" ");
        expect(recorder.calls.length, `${label} called no service method`).toBeGreaterThan(0);
        for (const method of row.expects ?? []) {
          expect(recorder.calls, `${command}: ${label}`).toContain(method);
        }
        // Only the claude-code branch ever runs a program.
        if (row.configured !== true) expect(recorder.calls, label).not.toContain(RUN_CALL);
      }
    }
    // About fifty CLI runs, the benchmark among them: over a second alone, and past the 5 s
    // default once in a full parallel run. A wiring failure fails on its assertions, not the clock.
  }, 30_000);

  it("the exempt commands really touch no store", async () => {
    const dir = tmpDir("pb-nobypass-");
    for (const argv of [["help"], ["hosts"], ["install", "--host", "codex"]]) {
      await runCli(argv, io(dir, { argv }));
    }
    expect(fs.existsSync(path.join(dir, "store"))).toBe(false);
  });
});
