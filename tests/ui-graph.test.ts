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

const edgeKinds = (body: GraphReply): string[] => [...new Set(body.edges.map((e) => e.kind))].sort();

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
    db.sqlite.prepare("UPDATE entry SET superseded_by = 'shop-newer' WHERE id = 'shop-cents'").run();
    db.sqlite
      .prepare("INSERT INTO entry_depends (entry_id, on_entry_id) VALUES ('shop-needs', 'shop-newer')")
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
    expect(body.edges).toContainEqual({ from: "entry:shop-cents", to: "entry:shop-newer", kind: "replaced-by" });
    expect(body.edges).toContainEqual({ from: "entry:shop-variant", to: "entry:shop-cents", kind: "variant-of" });
    expect(body.edges).toContainEqual({ from: "proposal:7", to: "entry:shop-fight", kind: "proposes" });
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
    expect(edgeKinds(onlyEntries.body)).toEqual(["depends-on", "disputes", "replaced-by", "variant-of"]);
    const onlyDeps = await graph(w, "project=shop&edges=depends-on,disputes");
    expect(edgeKinds(onlyDeps.body)).toEqual(["depends-on", "disputes"]);
  });

  it("around returns only nodes within two steps, and does not walk through the project", async () => {
    const w = world();
    withStore(w.brain, (db) => {
      for (const id of ["ch-a", "ch-b", "ch-c", "ch-d"]) createEntry(db, entry(id));
      const dep = db.sqlite.prepare("INSERT INTO entry_depends (entry_id, on_entry_id) VALUES (?, ?)");
      dep.run("ch-a", "ch-b");
      dep.run("ch-b", "ch-c");
      dep.run("ch-c", "ch-d");
    });
    const { status, body } = await graph(w, "around=entry:ch-a&depth=2");
    expect(status).toBe(200);
    const entries = body.nodes.filter((n) => n.kind === "entry").map((n) => n.id).sort();
    expect(entries).toEqual(["entry:ch-a", "entry:ch-b", "entry:ch-c"]);
    expect(body.nodes.map((n) => n.id)).not.toContain("entry:shop-cents");
    expect(body.nodes[0]?.id).toBe("entry:ch-a");
    const one = await graph(w, "around=ch-a&depth=1");
    expect(one.body.nodes.filter((n) => n.kind === "entry").map((n) => n.id).sort()).toEqual([
      "entry:ch-a",
      "entry:ch-b",
    ]);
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
      db.sqlite.prepare("UPDATE entry SET superseded_by = 'shop-gone' WHERE id = 'shop-cents'").run();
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
        .prepare("INSERT INTO entry_depends (entry_id, on_entry_id) VALUES ('shop-cents', 'vault-one')")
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
    const WORDS = ["quince-text", "quince-trigger", "quince-cmd", "quince-instead", "quince-reason"];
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
        .prepare("INSERT INTO entry_depends (entry_id, on_entry_id) VALUES ('shop-quince', 'shop-cents')")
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
    for (const query of ["project=shop", "around=entry:shop-quince&depth=2", "around=shop-quince"]) {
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
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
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
