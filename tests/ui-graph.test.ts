import { afterEach, describe, expect, it } from "vitest";
import { createEntry } from "../src/storage/store.js";
import type { GraphNode, GraphReply } from "../src/ui/types.js";
import { cleanup } from "./helpers.js";
import { closeServers, get, withStore, world, type World } from "./ui-helpers.js";

afterEach(async () => {
  await closeServers();
  cleanup();
});

const AT = "2026-01-01T00:00:00Z";

const graph = (w: World, query: string) => get<GraphReply>(w.brain, `/api/graph?${query}`);

const entry = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: "fact" as const,
  scope: "project" as const,
  scopeKey: "shop",
  text: `Plain text of ${id}.`,
  triggers: [`trigger of ${id}`],
  stability: "decision" as const,
  ...extra,
});

const node = (body: GraphReply, id: string): GraphNode => {
  const found = body.nodes.find((n) => n.id === id);
  if (found === undefined) throw new Error(`no node ${id} in ${JSON.stringify(body.nodes)}`);
  return found;
};

const edgeKinds = (body: GraphReply): string[] =>
  [...new Set(body.edges.map((e) => e.kind))].sort();

/** A shop with every one of the ten edge kinds present once. */
function seedAll(w: World): { doc: string; record: string; session: string } {
  const session = w.open("edge-session", w.shop);
  const doc = w.brain.service.trackArtifact({ file: w.plan, cwd: w.shop }).artifact.id;
  const { record } = w.brain.service.saveSessionRecord({
    cwd: w.shop,
    session,
    title: "Edge stretch",
    entries: ["shop-cents"],
    artifacts: [doc],
  });
  withStore(w.brain, (db) => {
    createEntry(db, entry("shop-newer"));
    createEntry(db, entry("shop-variant", { variantOf: "shop-cents" }));
    createEntry(db, entry("shop-needs"));
    createEntry(db, entry("shop-fight"));
    db.sqlite
      .prepare("UPDATE entry SET superseded_by = 'shop-newer' WHERE id = 'shop-cents'")
      .run();
    db.sqlite
      .prepare(
        "INSERT INTO entry_depends (entry_id, on_entry_id) VALUES ('shop-needs', 'shop-newer')",
      )
      .run();
    db.sqlite
      .prepare("INSERT INTO dispute (a_id, b_id, opened_at) VALUES ('shop-fight', 'shop-newer', ?)")
      .run(AT);
    db.sqlite
      .prepare(
        `INSERT INTO evidence_reference (entry_id, kind, pointer, created_at)
         VALUES ('shop-needs', 'artifact', ?, ?)`,
      )
      .run(doc, AT);
    db.sqlite.prepare("UPDATE artifact SET session_id = ? WHERE id = ?").run(session, doc);
    db.sqlite
      .prepare(
        `INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
           target_entry_id, content_hash, token_hash, status, created_at)
         VALUES (7, 'shop', 'revision', '{}', 'instance', 'stated', 'agent', 'shop-fight',
           'h', 't', 'open', ?)`,
      )
      .run(AT);
  });
  return { doc, record: record.id, session };
}

describe("ui graph", () => {
  it("returns every one of the ten edge kinds when each is seeded", async () => {
    const w = world();
    seedAll(w);
    const { status, body } = await graph(w, "project=shop");
    expect(status).toBe(200);
    expect(edgeKinds(body)).toEqual(
      [
        "belongs-to",
        "depends-on",
        "disputes",
        "evidence",
        "mentions",
        "produced-in",
        "proposes",
        "record-of",
        "replaced-by",
        "variant-of",
      ].sort(),
    );
    expect(body.truncated).toBe(false);
    const ids = new Set(body.nodes.map((n) => n.id));
    for (const e of body.edges) {
      expect(ids.has(e.from), `${e.kind} from ${e.from}`).toBe(true);
      expect(ids.has(e.to), `${e.kind} to ${e.to}`).toBe(true);
    }
    expect(body.edges).toContainEqual({
      from: "entry:shop-cents",
      to: "entry:shop-newer",
      kind: "replaced-by",
    });
    expect(body.edges).toContainEqual({
      from: "entry:shop-variant",
      to: "entry:shop-cents",
      kind: "variant-of",
    });
    expect(body.edges).toContainEqual({
      from: "proposal:7",
      to: "entry:shop-fight",
      kind: "proposes",
    });
    expect(node(body, "proposal:7").kind).toBe("proposal");
    expect(node(body, "project:shop").label).toBe("Shop");
  });

  it("answers the same twice, in the same order", async () => {
    const w = world();
    seedAll(w);
    const a = await graph(w, "project=shop");
    const b = await graph(w, "project=shop");
    expect(b.body).toEqual(a.body);
  });

  it("filters by node kind and by edge kind", async () => {
    const w = world();
    seedAll(w);
    const onlyEntries = await graph(w, "project=shop&kinds=entry");
    expect(new Set(onlyEntries.body.nodes.map((n) => n.kind))).toEqual(new Set(["entry"]));
    expect(edgeKinds(onlyEntries.body)).toEqual([
      "depends-on",
      "disputes",
      "replaced-by",
      "variant-of",
    ]);
    const onlyDeps = await graph(w, "project=shop&edges=depends-on,disputes");
    expect(edgeKinds(onlyDeps.body)).toEqual(["depends-on", "disputes"]);
  });

  it("around returns only nodes within two steps, and does not walk through the project", async () => {
    const w = world();
    withStore(w.brain, (db) => {
      for (const id of ["ch-a", "ch-b", "ch-c", "ch-d"]) createEntry(db, entry(id));
      const dep = db.sqlite.prepare(
        "INSERT INTO entry_depends (entry_id, on_entry_id) VALUES (?, ?)",
      );
      dep.run("ch-a", "ch-b");
      dep.run("ch-b", "ch-c");
      dep.run("ch-c", "ch-d");
    });
    const { status, body } = await graph(w, "around=entry:ch-a&depth=2");
    expect(status).toBe(200);
    const entries = body.nodes
      .filter((n) => n.kind === "entry")
      .map((n) => n.id)
      .sort();
    expect(entries).toEqual(["entry:ch-a", "entry:ch-b", "entry:ch-c"]);
    expect(body.nodes.map((n) => n.id)).not.toContain("entry:shop-cents");
    expect(body.nodes[0]?.id).toBe("entry:ch-a");
    const one = await graph(w, "around=ch-a&depth=1");
    expect(
      one.body.nodes
        .filter((n) => n.kind === "entry")
        .map((n) => n.id)
        .sort(),
    ).toEqual(["entry:ch-a", "entry:ch-b"]);
  });

  it("cuts 600 entries to 500 nodes, newest first, and says so with the real totals", async () => {
    const w = world();
    withStore(w.brain, (db) => {
      for (let i = 0; i < 600; i++) createEntry(db, entry(`bulk-${String(i).padStart(3, "0")}`));
    });
    const { body } = await graph(w, "project=shop");
    expect(body.nodes).toHaveLength(500);
    expect(body.truncated).toBe(true);
    expect(body.total.nodes).toBe(1 + 3 + 600);
    expect(body.total.edges).toBeGreaterThanOrEqual(603);
    const ids = new Set(body.nodes.map((n) => n.id));
    for (const e of body.edges) expect(ids.has(e.from) && ids.has(e.to)).toBe(true);
    const again = await graph(w, "project=shop");
    expect(again.body).toEqual(body);
  });

  it("a superseded_by naming a deleted entry yields a missing node", async () => {
    const w = world();
    withStore(w.brain, (db) => {
      db.sqlite
        .prepare("UPDATE entry SET superseded_by = 'shop-gone' WHERE id = 'shop-cents'")
        .run();
      db.sqlite.prepare("UPDATE entry SET state = 'deleted' WHERE id = 'shop-gone'").run();
    });
    const { body } = await graph(w, "project=shop");
    expect(node(body, "entry:shop-gone")).toMatchObject({ kind: "entry", missing: true });
    expect(body.edges).toContainEqual({
      from: "entry:shop-cents",
      to: "entry:shop-gone",
      kind: "replaced-by",
    });
  });

  it("a link to an entry in another project is left out, a link to a gone row is kept as missing", async () => {
    const w = world();
    withStore(w.brain, (db) => {
      createEntry(db, entry("vault-one", { scopeKey: "vault" }));
      db.sqlite
        .prepare(
          "INSERT INTO entry_depends (entry_id, on_entry_id) VALUES ('shop-cents', 'vault-one')",
        )
        .run();
    });
    const { body } = await graph(w, "project=shop");
    expect(body.nodes.map((n) => n.id)).not.toContain("entry:vault-one");
    expect(edgeKinds(body)).not.toContain("depends-on");
    const both = await graph(w, "around=entry:shop-cents&depth=1");
    expect(both.body.nodes.map((n) => n.id)).toContain("entry:vault-one");
  });

  it("names a sensitive entry only as 'sensitive entry' and shows a private project as private", async () => {
    const w = world();
    withStore(w.brain, (db) => {
      createEntry(db, entry("vault-note", { scopeKey: "vault" }));
    });
    const shop = await graph(w, "project=shop");
    expect(node(shop.body, "entry:shop-secret")).toMatchObject({
      kind: "entry",
      label: "sensitive entry",
    });
    expect(JSON.stringify(shop.body)).not.toContain("marmalade");
    expect(JSON.stringify(shop.body)).not.toContain("vault door");
    const vault = await graph(w, "project=vault");
    expect(vault.status).toBe(200);
    expect(node(vault.body, "project:vault")).toMatchObject({ label: "Vault", private: true });
    expect(node(vault.body, "entry:vault-note").private).toBe(true);
    expect(node(shop.body, "project:shop").private).toBeUndefined();
  });

  it("carries no word of a sensitive entry in any node, edge or tooltip field", async () => {
    const w = world();
    const WORDS = [
      "quince-text",
      "quince-trigger",
      "quince-cmd",
      "quince-instead",
      "quince-reason",
    ];
    withStore(w.brain, (db) => {
      createEntry(db, {
        id: "shop-quince",
        type: "constraint",
        scope: "project",
        scopeKey: "shop",
        text: "Never run quince-text unasked.",
        triggers: ["quince-trigger"],
        stability: "decision",
        sensitive: true,
        action: { action: "ask-first", commands: ["quince-cmd"], instead: "quince-instead" },
      });
      db.sqlite
        .prepare(
          "INSERT INTO entry_depends (entry_id, on_entry_id) VALUES ('shop-quince', 'shop-cents')",
        )
        .run();
      db.sqlite
        .prepare(
          `INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
             target_entry_id, content_hash, token_hash, status, created_at)
           VALUES (9, 'shop', 'revision', ?, 'instance', 'stated', 'agent', 'shop-quince',
             'h', 't', 'open', ?)`,
        )
        .run(JSON.stringify({ reason: "quince-reason", patch: { text: "quince-text" } }), AT);
    });
    for (const query of [
      "project=shop",
      "around=entry:shop-quince&depth=2",
      "around=shop-quince",
    ]) {
      const reply = await graph(w, query);
      expect(reply.status, query).toBe(200);
      const text = JSON.stringify(reply.body);
      for (const word of WORDS) expect(text, `${query} leaks ${word}`).not.toContain(word);
      const quince = reply.body.nodes.find((n) => n.id === "entry:shop-quince");
      expect(quince, query).toMatchObject({ label: "sensitive entry" });
      expect(quince?.sub === undefined || quince.sub === "sensitive entry").toBe(true);
    }
  });

  it("writes nothing: every table keeps its row count", async () => {
    const w = world();
    seedAll(w);
    const counts = (): Record<string, number> =>
      withStore(w.brain, (db) => {
        const out: Record<string, number> = {};
        const tables = db.sqlite
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
          )
          .all();
        for (const t of tables) {
          const name = String(t["name"]);
          out[name] = Number(db.sqlite.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get()?.["n"]);
        }
        return out;
      });
    const before = counts();
    await graph(w, "project=shop");
    await graph(w, "around=entry:shop-cents");
    await graph(w, "project=vault&kinds=entry&edges=belongs-to");
    expect(counts()).toEqual(before);
  });

  it("answers 400 to a bad query and 404 to an unknown project or centre", async () => {
    const w = world();
    for (const q of [
      "",
      "project=shop&around=entry:shop-cents",
      "project=shop&kinds=bogus",
      "project=shop&edges=bogus",
      "around=entry:shop-cents&depth=9",
      "around=entry:shop-cents&depth=x",
    ]) {
      expect((await graph(w, q)).status, q).toBe(400);
    }
    expect((await graph(w, "project=nope")).status).toBe(404);
    expect((await graph(w, "around=entry:nope")).status).toBe(404);
  });
});

describe("ui graph, fix round 1", () => {
  const PTR = ["quince-pointer", "quince-mention", "quince-plain", "quince-entry-pointer"];

  function pointers(w: World): void {
    const session = w.open("ptr-session", w.shop);
    const { record } = w.brain.service.saveSessionRecord({
      cwd: w.shop,
      session,
      title: "Names things",
      entries: ["shop-cents"],
    });
    withStore(w.brain, (db) => {
      const ev = db.sqlite.prepare(
        "INSERT INTO evidence_reference (entry_id, kind, pointer, created_at) VALUES (?, ?, ?, ?)",
      );
      ev.run("shop-secret", "artifact", "quince-pointer", AT);
      ev.run("shop-secret", "entry", "quince-pointer", AT);
      ev.run("shop-cents", "artifact", "quince-plain", AT);
      ev.run("shop-cents", "entry", "quince-entry-pointer", AT);
      db.sqlite
        .prepare(
          "UPDATE session_record SET body = json_set(body, '$.entries', json(?)) WHERE id = ?",
        )
        .run(JSON.stringify(["quince-mention", "shop-cents"]), record.id);
    });
  }

  it("never echoes an evidence pointer or a mention that names no row", async () => {
    const w = world();
    pointers(w);
    for (const q of [
      "project=shop",
      "around=entry:shop-secret&depth=2",
      "around=shop-secret",
      "around=entry:shop-cents&depth=2",
      "around=shop-cents",
    ]) {
      const reply = await graph(w, q);
      expect(reply.status, q).toBe(200);
      const text = JSON.stringify(reply.body);
      for (const word of PTR) expect(text, `${q} echoes ${word}`).not.toContain(word);
    }
    const shop = (await graph(w, "project=shop")).body;
    const missing = shop.nodes.filter((n) => n.missing === true);
    expect(missing.map((n) => n.label).sort()).toEqual([
      "missing document",
      "missing entry",
      "missing entry",
    ]);
    for (const n of missing) expect(n.id).toMatch(/^missing:[a-z]+:\d+$/);
    // The sensitive entry draws no evidence edge to an unresolved target.
    expect(
      shop.edges.filter((e) => e.from === "entry:shop-secret" && e.kind === "evidence"),
    ).toEqual([]);
    // A mention that names no row is drawn as a missing entry, from the record.
    expect(
      shop.edges.filter((e) => e.kind === "mentions" && e.to.startsWith("missing:entry:")),
    ).toHaveLength(1);
    const again = (await graph(w, "project=shop")).body;
    expect(again).toEqual(shop);
  });

  it("keeps entries over sessions when the node cap bites", async () => {
    const w = world();
    withStore(w.brain, (db) => {
      const ins = db.sqlite.prepare(
        `INSERT INTO session (id, host, host_session_id, project_id, cwd, started_at, last_seen_at)
         VALUES (?, 'codex', ?, 'shop', '/x', '2999-01-01T00:00:00Z', '2999-01-01T00:00:00Z')`,
      );
      for (let i = 0; i < 520; i++) ins.run(`flood-${String(i).padStart(3, "0")}`, `h${String(i)}`);
    });
    const { body } = await graph(w, "project=shop");
    expect(body.truncated).toBe(true);
    expect(body.nodes).toHaveLength(500);
    expect(body.nodes[0]?.id).toBe("project:shop");
    for (const id of ["shop-cents", "shop-gone", "shop-secret"]) {
      expect(body.nodes.map((n) => n.id)).toContain(`entry:${id}`);
    }
  });

  it("cuts edges at 2000 and says truncated when only edges overflow", async () => {
    const w = world();
    withStore(w.brain, (db) => {
      const ids: string[] = [];
      for (let i = 0; i < 70; i++) {
        const id = `mesh-${String(i).padStart(2, "0")}`;
        ids.push(id);
        createEntry(db, entry(id));
      }
      const dep = db.sqlite.prepare(
        "INSERT INTO entry_depends (entry_id, on_entry_id) VALUES (?, ?)",
      );
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) dep.run(ids[i] ?? "", ids[j] ?? "");
      }
    });
    const { body } = await graph(w, "project=shop");
    expect(body.nodes.length).toBeLessThan(500);
    expect(body.edges).toHaveLength(2000);
    expect(body.total.edges).toBeGreaterThan(2000);
    expect(body.truncated).toBe(true);
  });

  it("marks the sessions, records and documents of a private project private", async () => {
    const w = world();
    const id = w.open("vault-s", w.vault);
    w.brain.service.saveSessionRecord({ cwd: w.vault, session: id, title: "Quiet stretch" });
    w.brain.service.trackArtifact({ file: w.plan, cwd: w.vault });
    const { body } = await graph(w, "project=vault");
    for (const kind of ["session", "record", "document"] as const) {
      const found = body.nodes.filter((n) => n.kind === kind);
      expect(found.length, kind).toBeGreaterThan(0);
      for (const n of found) expect(n.private, `${kind} ${n.id}`).toBe(true);
    }
  });

  it("flags a proposal node as sensitive by the proposals rule", async () => {
    const w = world();
    withStore(w.brain, (db) => {
      const ins = db.sqlite.prepare(
        `INSERT INTO proposal (id, project_id, kind, payload, scope, source_class, origin,
           target_entry_id, content_hash, token_hash, status, created_at)
         VALUES (?, 'shop', 'revision', ?, 'instance', 'stated', 'agent', ?, 'h', ?, 'open', ?)`,
      );
      ins.run(21, "{}", "shop-cents", "t1", AT);
      ins.run(22, "{}", "shop-secret", "t2", AT);
      ins.run(23, JSON.stringify({ entry: { sensitive: true } }), "shop-cents", "t3", AT);
    });
    const { body } = await graph(w, "project=shop");
    const flag = (n: number) => body.nodes.find((x) => x.id === `proposal:${String(n)}`)?.sensitive;
    expect([flag(21), flag(22), flag(23)]).toEqual([false, true, true]);
    expect(body.nodes.find((x) => x.id === "proposal:22")?.label).toBe("proposal p22");
    // An entry node says it is sensitive when it is, and says nothing otherwise.
    expect(body.nodes.find((x) => x.id === "entry:shop-cents")?.sensitive).toBeUndefined();
    expect(body.nodes.find((x) => x.id === "entry:shop-secret")?.sensitive).toBe(true);
  });
});
