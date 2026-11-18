import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { locateClaudeCodeArtifact } from "../src/artifacts/locators/claude-code.js";
import { renderPack } from "../src/render/pack-text.js";
import { createClaudeCodeAdapter } from "../src/plugins/claude-code/hooks.js";
import { countSecretLike } from "../src/safety/secrets.js";
import { cleanup, testBrain, tmpDir } from "./helpers.js";

afterEach(cleanup);

const PLAN_V1 = `# Phase 1 implementation plan

## Storage
Use SQLite with immutable revisions.

## Retrieval
Lexical matching first.

### Ranking
Narrowest scope wins.

## Rollout
Ship behind a flag.
`;

function setup() {
  const brain = testBrain();
  const project = tmpDir("pb-proj-");
  const other = tmpDir("pb-other-");
  brain.service.saveProject({ id: "demo", name: "Demo", root: project });
  brain.service.saveProject({ id: "other", name: "Other", root: other });
  // Where a host keeps plans: outside the project, under a generated name.
  const { home } = brain;
  const hostPlans = path.join(home, ".claude", "plans");
  fs.mkdirSync(hostPlans, { recursive: true });
  const plan = path.join(hostPlans, "read-the-docs-and-sharded-tide.md");
  fs.writeFileSync(plan, PLAN_V1);
  return { ...brain, project, other, home, plan };
}

function storeFiles(storeDir: string): string[] {
  const dir = path.join(storeDir, "artifacts");
  return fs.existsSync(dir)
    ? (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.includes("."))
    : [];
}

describe("tracking a plan", () => {
  it("records a pointer, indexes the headings, and archives a copy inside the store", () => {
    const { service, storeDir, project, plan } = setup();
    const result = service.trackArtifact({ file: plan, cwd: project });
    expect(result.outcome).toBe("copied");
    expect(result.artifact).toMatchObject({
      projectId: "demo",
      kind: "plan",
      title: "Phase 1 implementation plan",
      phase: "Phase 1",
      status: "live",
      versions: 1,
    });
    const copies = storeFiles(storeDir);
    expect(copies).toHaveLength(1);
    expect(
      result.artifact.latestSnapshot?.startsWith(storeDir.replaceAll("\\", "/").toLowerCase()) ??
        false,
    ).toBe(/^[a-z]:/i.test(storeDir));
    expect(fs.readFileSync(path.join(storeDir, "artifacts", copies[0] ?? ""), "utf8")).toBe(
      PLAN_V1,
    );
  });

  it("answers 'what was the phase 1 plan' with a pointer, not the document", () => {
    const { service, project, plan } = setup();
    const { artifact } = service.trackArtifact({ file: plan, cwd: project });
    const pack = service.getContext({
      task: "what was the phase 1 implementation plan?",
      cwd: project,
    });
    expect(pack.artifacts).toEqual([
      expect.objectContaining({ id: artifact.id, kind: "plan", phase: "Phase 1", status: "live" }),
    ]);
    expect(pack.resolution.matchClass).toBe("known");
    const text = renderPack(pack);
    expect(text).toContain("Related plans and documents (pointers only");
    expect(text).not.toContain("immutable revisions");
    expect(pack.resolution.estimatedTokens).toBeLessThan(200);
  });

  it("survives the original being deleted: the pointer moves to the archived copy", () => {
    const { service, project, plan } = setup();
    const { artifact } = service.trackArtifact({ file: plan, cwd: project });
    fs.rmSync(plan);
    expect(service.scanArtifacts()).toMatchObject({ checked: 1, nowArchived: [artifact.id] });

    const pack = service.getContext({ task: "phase 1 implementation plan", cwd: project });
    expect(pack.artifacts[0]).toMatchObject({ id: artifact.id, status: "archived" });
    expect(pack.artifacts[0]?.path).toBe(artifact.latestSnapshot);

    const read = service.getArtifact({ id: artifact.id, cwd: project, section: "retrieval" });
    expect(read.from).toBe("archived-copy");
    expect(read.text).toBe(
      "## Retrieval\nLexical matching first.\n\n### Ranking\nNarrowest scope wins.\n",
    );
    expect(read.sections).toEqual([
      "Phase 1 implementation plan",
      "Storage",
      "Retrieval",
      "Ranking",
      "Rollout",
    ]);
  });

  it("keeps every version when the plan is edited, and nothing is overwritten", () => {
    const { service, storeDir, project, plan } = setup();
    const { artifact } = service.trackArtifact({ file: plan, cwd: project });
    expect(service.trackArtifact({ file: plan, cwd: project }).outcome).toBe("unchanged");

    fs.writeFileSync(plan, PLAN_V1.replace("Ship behind a flag.", "Ship to everyone."));
    expect(service.scanArtifacts().newVersions).toEqual([artifact.id]);
    expect(service.listArtifacts({ cwd: project })[0]?.versions).toBe(2);
    expect(storeFiles(storeDir)).toHaveLength(2);

    expect(
      service.getArtifact({ id: artifact.id, cwd: project, section: "rollout" }).text,
    ).toContain("everyone");
    const first = service.getArtifact({
      id: artifact.id,
      cwd: project,
      section: "rollout",
      version: 1,
    });
    expect(first).toMatchObject({ from: "archived-copy", version: 1 });
    expect(first.text).toContain("behind a flag");
  });

  it("caps what it returns and says when it cut", () => {
    const { service, project } = setup();
    const big = path.join(project, "docs", "plans", "big-plan.md");
    fs.mkdirSync(path.dirname(big), { recursive: true });
    fs.writeFileSync(big, `# Big plan\n\n${"word ".repeat(5000)}`);
    const { artifact } = service.trackArtifact({ file: big, cwd: project });
    const read = service.getArtifact({ id: artifact.id, cwd: project });
    expect(read.text.length).toBe(6000);
    expect(read.truncated).toBe(true);
  });

  it("does not show one project's plan to a session in another", () => {
    const { service, project, other, plan } = setup();
    service.trackArtifact({ file: plan, cwd: project });
    const pack = service.getContext({ task: "phase 1 implementation plan", cwd: other });
    expect(pack.artifacts).toEqual([]);
    expect(service.listArtifacts({ cwd: other })).toEqual([]);
  });

  it("refuses files it should not take: missing, a folder, too large, or outside any project", () => {
    const { service, project } = setup();
    expect(() => service.trackArtifact({ file: "nope.md", cwd: project })).toThrow(/not found/);
    expect(() => service.trackArtifact({ file: project, cwd: project })).toThrow(/not found/);
    const huge = path.join(project, "huge-plan.md");
    fs.writeFileSync(huge, "x".repeat(2 * 1024 * 1024 + 1));
    expect(() => service.trackArtifact({ file: huge, cwd: project })).toThrow(/larger than/);
    const stray = path.join(tmpDir(), "plan.md");
    fs.writeFileSync(stray, "# Stray");
    expect(() => service.trackArtifact({ file: stray, cwd: path.dirname(stray) })).toThrow(
      /Only documents inside a registered project/,
    );
  });
});

describe("secrets in a document", () => {
  it("records a pointer only and copies nothing, for several kinds of secret", () => {
    const samples = [
      "export GITHUB_TOKEN=ghp_FAKE0000FAKE0000FAKE0000FAKE0000FAKE",
      "db: postgres://report:FAKE-Passw0rd-0000@db.internal:5432/erp",
      "api_key = FAKEFAKEFAKEFAKE1234",
      "-----BEGIN RSA PRIVATE KEY-----\nFAKE\n-----END RSA PRIVATE KEY-----",
      "Authorization: Bearer FAKEfakeFAKEfakeFAKEfake1234",
    ];
    for (const [i, secret] of samples.entries()) {
      const { service, storeDir, project } = setup();
      const file = path.join(project, `deploy-plan-${String(i)}.md`);
      fs.writeFileSync(file, `# Deploy plan\n\n## Steps\n${secret}\n`);
      const result = service.trackArtifact({ file, cwd: project });
      expect(result.outcome, secret.slice(0, 20)).toBe("pointer-only");
      expect(result.artifact.status).toBe("pointer-only");
      expect(result.artifact.title).toBe(`deploy-plan-${String(i)}.md`);
      expect(storeFiles(storeDir)).toEqual([]);
      const db = fs.readdirSync(storeDir).filter((f) => f.startsWith("brain.db"));
      const bytes = Buffer.concat(db.map((f) => fs.readFileSync(path.join(storeDir, f))));
      expect(bytes.includes("FAKE")).toBe(false);
      expect(service.getArtifact({ id: result.artifact.id, cwd: project })).toMatchObject({
        from: "none",
        text: "",
      });
    }
  });

  it("stops serving a live file that gained a secret after it was tracked", () => {
    const { service, project, plan } = setup();
    const { artifact } = service.trackArtifact({ file: plan, cwd: project });
    fs.appendFileSync(plan, "\npassword: FAKEhunter2hunter2\n");
    const read = service.getArtifact({ id: artifact.id, cwd: project });
    expect(read.from).toBe("archived-copy");
    expect(read.text).not.toContain("hunter2");
    expect(service.scanArtifacts().newVersions).toEqual([]);
    expect(service.listArtifacts({ cwd: project })[0]?.status).toBe("pointer-only");
  });

  it("does not flag ordinary prose", () => {
    expect(countSecretLike(PLAN_V1)).toBe(0);
    expect(
      countSecretLike("Rotate the token every 90 days and store the password in the vault."),
    ).toBe(0);
  });
});

describe("Claude Code plan capture", () => {
  it("recognises plan-like documents in the right places and ignores everything else", () => {
    const { project, home, plan } = setup();
    const at = (...parts: string[]) =>
      locateClaudeCodeArtifact(path.join(...parts), { home, projectRoot: project });
    expect(locateClaudeCodeArtifact(plan, { home, projectRoot: project })).toEqual({
      kind: "plan",
    });
    expect(at(project, "docs", "plans", "2026-11-18-phase1.md")).toEqual({ kind: "plan" });
    expect(at(project, "docs", "superpowers", "specs", "contract.md")).toEqual({ kind: "spec" });
    expect(at(project, "implementation-plan.md")).toEqual({ kind: "plan" });
    expect(at(project, ".claude", "project-journal", "workflow.md")).toEqual({ kind: "workflow" });
    expect(at(project, "README.md")).toBeNull();
    expect(at(project, "src", "plans", "planner.ts")).toBeNull();
    expect(at(project, "node_modules", "x", "plans", "a.md")).toBeNull();
    expect(at(home, "Documents", "plans", "holiday.md")).toBeNull();
    expect(at(home, ".claude", "settings.json")).toBeNull();
  });

  it("tracks a plan the session wrote, silently, filed under the session's project", () => {
    const { service, project, plan } = setup();
    const adapter = createClaudeCodeAdapter(service, project);
    const event = (
      tool: string,
      input: Record<string, unknown>,
      response: Record<string, unknown> = {},
    ) =>
      adapter.handle(
        "post-tool-use",
        JSON.stringify({
          cwd: project,
          session_id: "s-1",
          tool_name: tool,
          tool_input: input,
          tool_response: response,
        }),
      );

    expect(event("ExitPlanMode", { plan: "..." }, { filePath: plan })).toBe("");
    const tracked = service.listArtifacts({ cwd: project });
    expect(tracked).toHaveLength(1);
    expect(tracked[0]).toMatchObject({
      kind: "plan",
      originHost: "claude-code",
      projectId: "demo",
    });

    const source = path.join(project, "src", "index.ts");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, "export {};");
    expect(event("Write", { file_path: source })).toBe("");
    expect(event("Bash", { command: "ls" })).toBe("");
    expect(event("Write", { file_path: path.join(project, "docs", "plans", "missing.md") })).toBe(
      "",
    );
    expect(service.listArtifacts({ cwd: project })).toHaveLength(1);
  });

  it("does nothing, and creates no store, when the session is not in a registered project", () => {
    const brain = testBrain();
    const { home } = brain;
    const somewhere = tmpDir();
    const plan = path.join(home, ".claude", "plans", "p.md");
    fs.mkdirSync(path.dirname(plan), { recursive: true });
    fs.writeFileSync(plan, "# Plan");
    const adapter = createClaudeCodeAdapter(brain.service, somewhere);
    const input = JSON.stringify({
      cwd: somewhere,
      tool_name: "Write",
      tool_input: { file_path: plan },
    });
    expect(adapter.handle("post-tool-use", input)).toBe("");
    expect(fs.existsSync(brain.storeDir)).toBe(false);
  });
});
