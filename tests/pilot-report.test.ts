import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli, type CliIo } from "../src/cli/main.js";
import { parseSince } from "../src/service/pilot-report.js";
import { sessionIdFor } from "../src/sessions/ledger.js";
import { cleanup, tmpDir } from "./helpers.js";
import { learningWorld, queuedId, type LearningWorld } from "./learning-world.js";

// brain pilot report (Phase 5, slice 5.2.1): what the store recorded about one project's sessions,
// read-only, as numbers. No task text, no entry text.

afterEach(cleanup);

const HOUR = 3_600_000;

/**
 * Two Claude Code sessions in the shop and one in the depot, with packs, a checkpoint, proposals
 * and a mark. While only session a is open in the shop, the MCP server's proposals are recorded
 * against it. Once b is open too, the server cannot tell which host session it serves, so its
 * proposal and mark are recorded under its own "mcp" session row.
 */
function pilot(w: LearningWorld) {
  const a = w.service.openSession({ host: "claude-code", hostSessionId: "pilot-a", cwd: w.shop });
  if (a === null) throw new Error("no session");
  w.service.getContext({ task: "deploy billing", cwd: w.shop, session: a.id });
  w.service.getContext({
    task: "install dependency with a package script",
    cwd: w.shop,
    session: a.id,
  });
  // An explicit lookup of the depot from the shop: a lookup, not a pack of the shop's.
  w.service.getContext({ task: "pallet size", cwd: w.shop, project: "depot", session: a.id });
  w.service.reportCheckpoint({
    cwd: w.shop,
    session: a.id,
    kind: "progress",
    summary: "Deployed billing after the staging migration.",
  });
  const approved = queuedId(
    w.propose("The quokka build cache lives in .cache/build.", { session: "pilot-a" }),
  );
  const rejected = queuedId(
    w.propose("Invoices are printed twice by default.", { session: "pilot-a" }),
  );
  expect(w.service.ownerDecide({ id: approved, action: "approve" }).outcome).toBe("approved");
  expect(w.service.ownerDecide({ id: rejected, action: "reject" }).outcome).toBe("rejected");

  const b = w.service.openSession({ host: "claude-code", hostSessionId: "pilot-b", cwd: w.shop });
  const d = w.service.openSession({ host: "claude-code", hostSessionId: "pilot-d", cwd: w.depot });
  if (b === null || d === null) throw new Error("no session");
  w.service.getContext({ task: "write a sonnet about rain", cwd: w.shop, session: b.id });
  w.service.getContext({ task: "pallet size", cwd: w.depot, session: d.id });
  w.propose("The till drawer opens on refunds only.", { session: "pilot-b" });
  w.service.markEntry({
    cwd: w.shop,
    hostSession: w.mcp("pilot-b"),
    entryId: "shop-pnpm",
    kind: "helpful",
  });
  return { a, b, d, server: sessionIdFor("mcp", "pilot-b") };
}

const none = { raised: 0, approved: 0, rejected: 0, withdrawn: 0, open: 0 };

describe("pilotReport", () => {
  it("counts the project's packs, and gives each proposal and mark to exactly one session", () => {
    const w = learningWorld();
    const s = pilot(w);
    const r = w.service.pilotReport({ project: "shop" });

    expect(r.project).toBe("shop");
    expect(r.packs).toMatchObject({
      count: 3,
      overflow: 0,
      byClass: { known: 2, novel: 1 },
      unattributed: 0,
      foreignEntries: 0,
    });
    expect(r.packs.tokens.max).toBeLessThanOrEqual(1500);
    expect(r.lookups).toBe(1);

    expect(r.sessions.map((x) => [x.id, x.host])).toEqual([
      [s.a.id, "claude-code"],
      [s.b.id, "claude-code"],
      [s.server, "mcp"],
    ]);
    const [a, b, server] = r.sessions;
    expect(a).toMatchObject({ packs: 2, byClass: { known: 2 }, checkpoints: 1, records: 0 });
    expect(a?.proposals).toEqual({ raised: 2, approved: 1, rejected: 1, withdrawn: 0, open: 0 });
    expect(b).toMatchObject({ packs: 1, byClass: { novel: 1 }, proposals: none });
    expect(b?.marks).toEqual({ helpful: 0, harmful: 0 });
    expect(server).toMatchObject({ packs: 0, proposals: { ...none, raised: 1, open: 1 } });
    expect(server?.marks).toEqual({ helpful: 1, harmful: 0 });
    // The session sums equal the totals: nothing counted twice, nothing lost.
    const sum = (f: (x: (typeof r.sessions)[number]) => number) =>
      r.sessions.reduce((n, x) => n + f(x), 0);
    expect(sum((x) => x.proposals.raised)).toBe(r.proposals.raised);
    expect(sum((x) => x.marks.helpful + x.marks.harmful)).toBe(1);

    expect(r.proposals).toEqual({
      raised: 3,
      approved: 1,
      rejected: 1,
      withdrawn: 0,
      open: 1,
      decidedBy: { "owner-cli": 2 },
    });
    expect(r.marks).toEqual({ helpful: 1, harmful: 0 });
  });

  it("counts overflowing packs, harmful marks, packs with no session, and own-project lookups", () => {
    const w = learningWorld();
    const s = pilot(w);
    const tight = w.with({ limits: { maxTokens: 40 }, now: w.clock });
    tight.getContext({ task: "vat rounding and deploy billing", cwd: w.shop, session: s.a.id });
    // A get_context naming the project it is asked from is that project's own pack.
    w.service.getContext({ task: "ledger format", cwd: w.shop, project: "shop", session: s.a.id });
    // From the command line, with no session.
    w.service.getContext({ task: "ledger format", cwd: w.shop });
    w.service.markEntry({
      cwd: w.shop,
      hostSession: w.mcp("pilot-c"),
      entryId: "shop-ledger",
      kind: "harmful",
      severity: 2,
      reason: "It said rows, the code uses batches.",
    });
    const r = w.service.pilotReport({ project: "shop" });
    expect(r.packs.count).toBe(6);
    expect(r.packs.overflow).toBe(1);
    expect(r.packs.unattributed).toBe(1);
    expect(r.lookups).toBe(1);
    expect(r.marks).toEqual({ helpful: 1, harmful: 1 });
    expect(r.sessions.find((x) => x.id === s.a.id)?.packs).toBe(4);
  });

  it("finds another project's entries in this project's packs, by id", () => {
    const w = learningWorld();
    pilot(w);
    // A pack that should never happen: the depot's entry served in the shop.
    w.withDb((db) =>
      db.sqlite
        .prepare(
          `INSERT INTO retrieval_trace (at, project_id, lookup_project_id, frame_digest, match_class,
             selected, rejected, tokens, overflow) VALUES (?, 'shop', NULL, 'x', 'known', ?, '[]', 10, 0)`,
        )
        .run(w.clock().toISOString(), JSON.stringify(["shop-pnpm", "depot-pallets"])),
    );
    const r = w.service.pilotReport({ project: "shop" });
    expect(r.packs.foreignEntries).toBe(1);
  });

  it("holds no task or entry text, only ids and numbers", () => {
    const w = learningWorld();
    pilot(w);
    const text = JSON.stringify(w.service.pilotReport({ project: "shop" }));
    for (const said of [
      "deploy billing",
      "sonnet",
      "quokka",
      "staging migration",
      "pnpm for every",
    ]) {
      expect(text).not.toContain(said);
    }
  });

  it("counts only what happened since the date given, including older sessions still at work", () => {
    const w = learningWorld();
    const s = pilot(w);
    w.advance(48 * HOUR);
    const since = new Date(w.clock().getTime() - HOUR).toISOString();
    // Session a started before the date and is still working after it.
    w.service.touchSession({
      host: "claude-code",
      hostSessionId: "pilot-a",
      cwd: w.shop,
      countPrompt: true,
    });
    w.service.getContext({ task: "ledger format", cwd: w.shop, session: s.a.id });
    const late = w.service.openSession({ host: "claude-code", hostSessionId: "late", cwd: w.shop });
    if (late === null) throw new Error("no session");
    w.service.getContext({ task: "ledger format", cwd: w.shop, session: late.id });
    const r = w.service.pilotReport({ project: "shop", since });
    expect(r.since).toBe(since);
    expect(r.packs.count).toBe(2);
    expect(r.sessions.map((x) => [x.id, x.packs])).toEqual([
      [s.a.id, 1],
      [late.id, 1],
    ]);
    expect(r.sessions[0]?.checkpoints).toBe(0);
    expect(r.proposals.raised).toBe(0);
    expect(r.marks).toEqual({ helpful: 0, harmful: 0 });
  });

  it("reads a date alone as local midnight, and refuses what is not a date", () => {
    expect(parseSince("2026-11-25")).toBe(new Date(2026, 10, 25).toISOString());
    expect(parseSince("2026-11-25T09:30:00Z")).toBe("2026-11-25T09:30:00.000Z");
    expect(parseSince("2026-11-25T09:30")).toBe(new Date(2026, 10, 25, 9, 30).toISOString());
    for (const bad of ["last week", "25/11/2026", "2026-13-45x", ""]) {
      expect(() => parseSince(bad), bad).toThrow(/not a date/);
    }
  });

  it("refuses an unknown project", () => {
    const w = learningWorld();
    expect(() => w.service.pilotReport({ project: "nowhere" })).toThrow(/not found/);
    expect(() => w.service.pilotReport({ project: "shop", since: "last week" })).toThrow(/date/);
  });

  it("reports an empty project as zeros, not an error", () => {
    const w = learningWorld();
    const r = w.service.pilotReport({ project: "vault" });
    expect(r.packs).toEqual({
      count: 0,
      tokens: { min: 0, median: 0, max: 0 },
      overflow: 0,
      byClass: {},
      unattributed: 0,
      foreignEntries: 0,
    });
    expect(r.sessions).toEqual([]);
  });
});

describe("brain pilot report", () => {
  function cli(w: LearningWorld) {
    const out: string[] = [];
    const err: string[] = [];
    const io: CliIo = {
      out: (t) => out.push(t),
      err: (t) => err.push(t),
      readStdin: () => Promise.resolve("{}"),
      startMcp: () => Promise.resolve(),
      env: { PROJECT_BRAIN_HOME: w.storeDir },
      cwd: w.outside,
      moduleDir: tmpDir("pb-module-"),
      bundlePath: path.join(w.storeDir, "brain.mjs"),
      home: w.home,
      appData: w.home,
      confirm: () => Promise.resolve(false),
      interactive: false,
      now: w.clock,
    };
    return { io, out, err };
  }

  it("prints a short summary, and the full numbers with --json", async () => {
    const w = learningWorld();
    pilot(w);
    const c = cli(w);
    expect(await runCli(["pilot", "report", "--project", "shop"], c.io), c.err.join(" ")).toBe(0);
    const printed = c.out.join("\n");
    expect(printed).toMatch(/Pilot report: shop/);
    expect(printed).toMatch(/automatic packs 3/);
    expect(printed).toMatch(
      /proposals raised 3, approved 1, rejected 1, withdrawn 0, open 1; decided by: owner-cli 2/,
    );
    expect(printed).toMatch(/entries of another project in these packs 0 \(target 0\)/);
    expect(printed).toMatch(/mcp \(an MCP server process not tied to one host session\)/);
    const j = cli(w);
    expect(
      await runCli(["pilot", "report", "--project", "shop", "--json"], j.io),
      j.err.join(" "),
    ).toBe(0);
    expect(JSON.parse(j.out.join("\n"))).toMatchObject({ project: "shop", packs: { count: 3 } });
  });

  it("says there is nothing to compare yet, not to give a baseline that was given", async () => {
    const w = learningWorld();
    const c = cli(w);
    expect(
      await runCli(["pilot", "report", "--project", "shop", "--baseline-kb", "335"], c.io),
    ).toBe(0);
    expect(c.out.join("\n")).toMatch(/context saved: no tasks yet to compare with 335 KB/);
  });

  it("needs a project", async () => {
    const w = learningWorld();
    const c = cli(w);
    expect(await runCli(["pilot", "report"], c.io)).toBe(2);
    expect(c.err.join("\n")).toMatch(/Usage: brain pilot report --project <id>/);
  });
});
